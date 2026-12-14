import { Request, Response, NextFunction } from "express";
import { eventHub, EventHub } from "../events/eventHub";
import { AppError } from "../utils/errors";

export class EventsController {
  constructor(private readonly hub: EventHub = eventHub) {}

  streamEvents = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw AppError.unauthenticated("Authentication required");
      }

      if (!req.restaurantId) {
        throw AppError.forbidden("No restaurant associated with this user account");
      }

      // Disable HTTP socket timeouts for long-lived SSE connections
      req.setTimeout(0);
      res.setTimeout?.(0);

      const client = await this.hub.addClient({
        userId: req.user.userId,
        restaurantId: req.restaurantId,
        role: req.user.role,
        tokenExp: req.user.exp,
        res,
      });

      const onDisconnect = () => {
        client.close();
      };

      res.on("close", onDisconnect);
      res.on("error", onDisconnect);
      req.on("aborted", onDisconnect);
    } catch (error) {
      next(error);
    }
  };
}

export const eventsController = new EventsController();
