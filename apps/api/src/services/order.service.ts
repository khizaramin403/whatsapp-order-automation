import {
  OrderStatus,
  OrderType,
  PaymentMethod,
  PaymentStatus,
  Role,
} from "@prisma/client";
import {
  canTransition,
  OrderStatus as SharedOrderStatus,
  OrderType as SharedOrderType,
} from "@app/shared";
import {
  orderRepository,
  OrderRepository,
  OrderQueryFilters,
  OrderWithRelations,
} from "../repositories/order.repository";
import { AppError } from "../utils/errors";
import { runWithTenantIfAbsent } from "../config/tenantContext";
import { AccessTokenPayload } from "./auth.service";
import { parsePagination, buildPaginationMeta, PaginationMeta } from "../utils/pagination";
import { storageProvider } from "../storage/localStorageProvider";
import type { IStorageProvider, ReadPaymentProofResult } from "../storage/storageProvider";
import { eventPublisher, type IEventPublisher } from "../events/eventPublisher";
import { safeEnqueuePushNotification, type PushEnqueuer } from "../queues/push.queue";
import {
  enqueueNewOrderEmailIfEnabled,
  type NewOrderEmailEnqueuer,
} from "../queues/email.queue";
import {
  safeEnqueueCustomerStatusMessage,
  type OutboundTextEnqueuer,
} from "../queues/whatsappOutbound.queue";
import {
  buildCustomerOrderStatusMessage,
  buildCustomerPaymentStatusMessage,
} from "../whatsapp/statusMessages";

export interface CreateOrderItemInput {
  menu_item_id: string;
  qty: number;
}

export interface CreateOrderInput {
  customer_id: string;
  type: OrderType;
  payment_method: PaymentMethod;
  items: CreateOrderItemInput[];
  address?: string | null;
  scheduled_for?: Date | null;
  note?: string | null;
  payment_proof_storage_key?: string | null;
}

export class OrderService {
  constructor(
    private readonly orderRepo: OrderRepository = orderRepository,
    private readonly storage: IStorageProvider = storageProvider,
    private readonly publisher: IEventPublisher = eventPublisher,
    private readonly pushEnqueuer: PushEnqueuer = safeEnqueuePushNotification,
    private readonly emailEnqueuer: NewOrderEmailEnqueuer = enqueueNewOrderEmailIfEnabled,
    private readonly statusMessageEnqueuer: OutboundTextEnqueuer = safeEnqueueCustomerStatusMessage
  ) {}

  private getEffectiveRestaurantId(user: AccessTokenPayload): string {
    if (!user.restaurantId) {
      throw AppError.forbidden("No restaurant associated with this account");
    }
    return user.restaurantId;
  }

  /**
   * Data protection and role-based response shaping:
   * - Chef: receives ONLY order number, status, type, items and quantities, notes and times.
   *   NO customer phone, NO address, NO payment info or financial totals.
   * - Rider: receives address, customer name and phone, and cash amount only for COD orders.
   *   NO payment proof.
   * - Owner & Manager: full access.
   */
  shapeOrderForRole(order: OrderWithRelations, role: Role): unknown {
    if (role === Role.chef) {
      return {
        id: order.id,
        restaurant_id: order.restaurant_id,
        number: order.number,
        type: order.type,
        status: order.status,
        scheduled_for: order.scheduled_for,
        created_at: order.created_at,
        updated_at: order.updated_at,
        items: order.items.map((i) => ({
          id: i.id,
          menu_item_id: i.menu_item_id,
          name_snapshot: i.name_snapshot,
          qty: i.qty,
        })),
        events: order.events.map((e) => ({
          id: e.id,
          status: e.status,
          note: e.note,
          created_at: e.created_at,
        })),
      };
    }

    if (role === Role.rider) {
      const isCod = order.payment_method === PaymentMethod.cod;
      return {
        id: order.id,
        restaurant_id: order.restaurant_id,
        number: order.number,
        type: order.type,
        status: order.status,
        address: order.address,
        scheduled_for: order.scheduled_for,
        created_at: order.created_at,
        updated_at: order.updated_at,
        payment_method: order.payment_method,
        cash_to_collect: isCod ? order.total : 0,
        customer: order.customer
          ? {
              name: order.customer.name,
              phone: order.customer.phone,
              last_address: order.customer.last_address,
            }
          : null,
        items: order.items.map((i) => ({
          id: i.id,
          name_snapshot: i.name_snapshot,
          qty: i.qty,
        })),
        events: order.events,
      };
    }

    // Owner, Manager, Super Admin: full access
    return order;
  }

  async getOrders(
    user: AccessTokenPayload,
    filters: OrderQueryFilters,
    queryPagination: Record<string, unknown>
  ): Promise<{ orders: unknown[]; meta: PaginationMeta }> {
    const restaurantId = this.getEffectiveRestaurantId(user);
    const { page, pageSize, skip, take } = parsePagination(queryPagination);

    const [orders, total] = await this.orderRepo.findMany(restaurantId, filters, { skip, take });
    const shapedOrders = orders.map((o) => this.shapeOrderForRole(o, user.role));
    const meta = buildPaginationMeta(page, pageSize, total);

    return { orders: shapedOrders, meta };
  }

  async getOrderById(user: AccessTokenPayload, orderId: string): Promise<unknown> {
    const restaurantId = this.getEffectiveRestaurantId(user);
    const order = await this.orderRepo.findById(restaurantId, orderId);

    if (!order) {
      throw AppError.notFound("Order not found");
    }

    return this.shapeOrderForRole(order, user.role);
  }

  async changeStatus(
    user: AccessTokenPayload,
    orderId: string,
    newStatus: OrderStatus,
    note?: string
  ): Promise<unknown> {
    const restaurantId = this.getEffectiveRestaurantId(user);
    const order = await this.orderRepo.findById(restaurantId, orderId);

    if (!order) {
      throw AppError.notFound("Order not found");
    }

    // 1. Transition rules check from @app/shared
    const allowed = canTransition(
      order.status as SharedOrderStatus,
      newStatus as SharedOrderStatus,
      order.type as SharedOrderType
    );
    if (!allowed) {
      throw AppError.invalidOrderTransition(
        `Cannot move ${order.status} to ${newStatus}`
      );
    }

    // 2. Role constraints check:
    // - Owner and Manager can execute any valid transition.
    // - Chef can ONLY move ACCEPTED -> PREPARING and PREPARING -> READY.
    // - Rider can ONLY move READY -> OUT_FOR_DELIVERY and OUT_FOR_DELIVERY -> DELIVERED, and ONLY for delivery orders.
    if (user.role === Role.chef) {
      const isChefAllowed =
        (order.status === OrderStatus.ACCEPTED && newStatus === OrderStatus.PREPARING) ||
        (order.status === OrderStatus.PREPARING && newStatus === OrderStatus.READY);

      if (!isChefAllowed) {
        throw AppError.forbidden(
          "Chef can only move orders from ACCEPTED to PREPARING or from PREPARING to READY"
        );
      }
    } else if (user.role === Role.rider) {
      if (order.type !== OrderType.delivery) {
        throw AppError.forbidden("Riders can only manage delivery orders");
      }

      const isRiderAllowed =
        (order.status === OrderStatus.READY && newStatus === OrderStatus.OUT_FOR_DELIVERY) ||
        (order.status === OrderStatus.OUT_FOR_DELIVERY && newStatus === OrderStatus.DELIVERED);

      if (!isRiderAllowed) {
        throw AppError.forbidden(
          "Rider can only move orders from READY to OUT_FOR_DELIVERY or from OUT_FOR_DELIVERY to DELIVERED"
        );
      }
    } else if (
      user.role !== Role.owner &&
      user.role !== Role.manager
    ) {
      throw AppError.forbidden("Insufficient permissions to transition order status");
    }

    const { order: updated, eventId } = await this.orderRepo.updateStatus(
      restaurantId,
      orderId,
      newStatus,
      {
        byUserId: user.userId,
        note,
      }
    );

    await this.publisher.publishOrderEvent({
      type: "order.updated",
      order: updated,
      previousStatus: order.status,
      statusChanged: true,
    });

    if (order.status !== newStatus) {
      const hotelName = (await this.orderRepo.findRestaurantName(restaurantId)) || "Restaurant";
      const messageBody = buildCustomerOrderStatusMessage({
        language: updated.customer.language,
        status: newStatus,
        orderType: updated.type,
        orderNumber: updated.number,
        hotelName,
      });

      if (messageBody) {
        await this.statusMessageEnqueuer({
          restaurantId,
          customerId: updated.customer_id,
          body: messageBody,
          orderId: updated.id,
          orderEventId: eventId,
        });
      }
    }

    return this.shapeOrderForRole(updated, user.role);
  }

  async updatePayment(
    user: AccessTokenPayload,
    orderId: string,
    paymentStatus: PaymentStatus
  ): Promise<unknown> {
    const restaurantId = this.getEffectiveRestaurantId(user);

    // Only Owner and Manager are allowed to verify or reject payments
    if (
      user.role !== Role.owner &&
      user.role !== Role.manager
    ) {
      throw AppError.forbidden("Only owner and manager can update payment status");
    }

    if (paymentStatus !== PaymentStatus.verified && paymentStatus !== PaymentStatus.not_received) {
      throw AppError.badRequest("Payment status can only be updated to verified or not_received");
    }

    const order = await this.orderRepo.findById(restaurantId, orderId);
    if (!order) {
      throw AppError.notFound("Order not found");
    }

    const { order: updated, eventId } = await this.orderRepo.updatePaymentStatus(
      restaurantId,
      orderId,
      paymentStatus,
      {
        byUserId: user.userId,
        note: `Payment marked as ${paymentStatus}`,
      }
    );

    await this.publisher.publishOrderEvent({
      type: "order.updated",
      order: updated,
      previousStatus: order.status,
      statusChanged: false,
    });

    if (order.payment_status !== paymentStatus) {
      const hotelName = (await this.orderRepo.findRestaurantName(restaurantId)) || "Restaurant";
      const messageBody = buildCustomerPaymentStatusMessage({
        language: updated.customer.language,
        paymentStatus,
        orderNumber: updated.number,
        hotelName,
      });

      if (messageBody) {
        await this.statusMessageEnqueuer({
          restaurantId,
          customerId: updated.customer_id,
          body: messageBody,
          orderId: updated.id,
          orderEventId: eventId,
        });
      }
    }

    return this.shapeOrderForRole(updated, user.role);
  }

  /**
   * Internal service function createOrder (for WhatsApp bot in Phase 4).
   * Atomically snapshots item names, item prices, computes totals, assigns next sequence number,
   * and creates order, order items and first timeline event inside a single transaction.
   */
  async createOrder(restaurantId: string, input: CreateOrderInput): Promise<OrderWithRelations> {
    if (!restaurantId) {
      throw AppError.badRequest("restaurantId is required to create an order");
    }

    if (!input.items || input.items.length === 0) {
      throw AppError.badRequest("Order must contain at least one item");
    }

    return runWithTenantIfAbsent(restaurantId, async () => {
      const created = await this.orderRepo.createOrderFromMenuItems(restaurantId, input);

      await this.publisher.publishOrderEvent({
        type: "order.created",
        order: created,
        statusChanged: true,
      });

      await this.pushEnqueuer({
        type: "order.created",
        restaurantId: created.restaurant_id,
        orderId: created.id,
        orderNumber: created.number,
        totalMinor: created.total,
      });

      await this.emailEnqueuer(created.restaurant_id, created.id);

      return created;
    });
  }

  /**
   * Retrieve the stored payment proof stream for an order (owner & manager only, tenant-isolated).
   */
  async getPaymentProof(
    user: AccessTokenPayload,
    orderId: string
  ): Promise<ReadPaymentProofResult> {
    const restaurantId = this.getEffectiveRestaurantId(user);

    if (user.role !== Role.owner && user.role !== Role.manager) {
      throw AppError.forbidden("Only owner and manager can view payment proofs");
    }

    return runWithTenantIfAbsent(restaurantId, async () => {
      const order = await this.orderRepo.findById(restaurantId, orderId);
      if (!order) {
        throw AppError.notFound("Order not found");
      }

      const proof = order.payment_proofs?.[0];
      if (!proof) {
        throw AppError.notFound("Payment proof not found for this order");
      }

      if (proof.status === "expired") {
        throw new AppError(
          "Payment proof has expired",
          410,
          "PAYMENT_PROOF_EXPIRED",
          { expired_at: proof.expired_at ?? null }
        );
      }

      const file = await this.storage.getPaymentProof({
        restaurantId,
        storageKey: proof.storage_key,
      });
      if (!file) {
        throw AppError.notFound("Payment proof file not found");
      }

      return file;
    });
  }

  /**
   * Attaches a re-uploaded payment proof from WhatsApp when an online order's payment
   * was marked as not_received, resets payment_status to pending_check, and notifies dashboard/push/email.
   */
  async attachReuploadedPaymentProof(
    restaurantId: string,
    orderId: string,
    storageKey: string
  ): Promise<OrderWithRelations> {
    return runWithTenantIfAbsent(restaurantId, async () => {
      const { order: updated, proofId } = await this.orderRepo.attachReuploadedPaymentProof(
        restaurantId,
        orderId,
        storageKey
      );

      await this.publisher.publishOrderEvent({
        type: "payment_proof.received",
        order: updated,
        statusChanged: false,
      });

      await this.pushEnqueuer({
        type: "payment_proof.received",
        restaurantId: updated.restaurant_id,
        orderId: updated.id,
        orderNumber: updated.number,
        totalMinor: updated.total,
      });

      await this.emailEnqueuer(updated.restaurant_id, updated.id, proofId);

      return updated;
    });
  }

  /**
   * Cancel customer's order via WhatsApp only if it is still PENDING.
   */
  async cancelOrderByCustomer(
    restaurantId: string,
    orderId: string
  ): Promise<{ cancelled: boolean; order: OrderWithRelations }> {
    return runWithTenantIfAbsent(restaurantId, async () => {
      const order = await this.orderRepo.findById(restaurantId, orderId);
      if (!order) {
        throw AppError.notFound("Order not found");
      }

      if (order.status !== OrderStatus.PENDING) {
        return { cancelled: false, order };
      }

      const { order: updated } = await this.orderRepo.updateStatus(
        restaurantId,
        orderId,
        OrderStatus.CANCELLED,
        {
          byUserId: null,
          note: "Cancelled by customer via WhatsApp",
        }
      );

      await this.publisher.publishOrderEvent({
        type: "order.updated",
        order: updated,
        previousStatus: order.status,
        statusChanged: true,
      });

      return { cancelled: true, order: updated };
    });
  }
}

export const orderService = new OrderService();
