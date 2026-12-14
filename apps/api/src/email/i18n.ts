import type { SupportedLanguage } from "@app/shared";

export interface EmailCatalog {
  newOrder: {
    subject: string;
    heading: string;
    subtitle: string;
    orderNumberLabel: string;
    customerLabel: string;
    orderTypeLabel: string;
    paymentLabel: string;
    itemsHeading: string;
    totalLabel: string;
    viewOrderButton: string;
    footerNote: string;
    orderTypes: {
      delivery: string;
      dine_in: string;
      pickup: string;
    };
    paymentMethods: {
      cod: string;
      online: string;
    };
    screenshotStatus: {
      received: string;
      notReceived: string;
    };
  };
  dailySummary: {
    subject: string;
    heading: string;
    subtitle: string;
    dateLabel: string;
    ordersCountLabel: string;
    totalSalesLabel: string;
    averageOrderLabel: string;
    paymentSplitHeading: string;
    codLabel: string;
    onlineLabel: string;
    cancelledRejectedLabel: string;
    topItemsHeading: string;
    noTopItems: string;
    soldQtySuffix: string;
    viewDashboardButton: string;
    footerNote: string;
  };
  testEmail: {
    subject: string;
    heading: string;
    body: string;
    button: string;
    footerNote: string;
  };
}

export const EMAIL_CATALOGS: Record<SupportedLanguage, EmailCatalog> = {
  en: {
    newOrder: {
      subject: "New order #{number}",
      heading: "New order received",
      subtitle: "A new WhatsApp order is waiting for your review.",
      orderNumberLabel: "Order",
      customerLabel: "Customer",
      orderTypeLabel: "Order type",
      paymentLabel: "Payment",
      itemsHeading: "Items",
      totalLabel: "Total",
      viewOrderButton: "View order",
      footerNote: "You received this email because new-order email alerts are enabled in Settings.",
      orderTypes: {
        delivery: "Delivery",
        dine_in: "Dine-in",
        pickup: "Pickup",
      },
      paymentMethods: {
        cod: "Cash on Delivery (COD)",
        online: "Online payment",
      },
      screenshotStatus: {
        received: "Screenshot received",
        notReceived: "No screenshot attached",
      },
    },
    dailySummary: {
      subject: "Daily summary — {date}",
      heading: "Daily operations summary",
      subtitle: "End-of-day report for {hotel}.",
      dateLabel: "Date",
      ordersCountLabel: "Total orders",
      totalSalesLabel: "Total sales",
      averageOrderLabel: "Average order value",
      paymentSplitHeading: "Payment breakdown",
      codLabel: "COD",
      onlineLabel: "Online",
      cancelledRejectedLabel: "Cancelled / rejected",
      topItemsHeading: "Top 3 items",
      noTopItems: "No items sold",
      soldQtySuffix: "sold",
      viewDashboardButton: "Open dashboard",
      footerNote: "You received this email because daily summary alerts are enabled in Settings.",
    },
    testEmail: {
      subject: "Test email from {hotel}",
      heading: "SMTP configuration verified",
      body: "This is a test email confirming that owner order alerts can be delivered from your server.",
      button: "Open dashboard",
      footerNote: "Sent using your configured SMTP settings.",
    },
  },
  ar: {
    newOrder: {
      subject: "طلب جديد #{number}",
      heading: "تم استلام طلب جديد",
      subtitle: "يوجد طلب جديد عبر واتساب بانتظار مراجعتك.",
      orderNumberLabel: "رقم الطلب",
      customerLabel: "العميل",
      orderTypeLabel: "نوع الطلب",
      paymentLabel: "الدفع",
      itemsHeading: "الأصناف",
      totalLabel: "الإجمالي",
      viewOrderButton: "عرض الطلب",
      footerNote: "يصلك هذا البريد لأن تنبيهات الطلبات الجديدة عبر البريد مفعلة في الإعدادات.",
      orderTypes: {
        delivery: "توصيل",
        dine_in: "تناول محلي",
        pickup: "استلام",
      },
      paymentMethods: {
        cod: "الدفع عند الاستلام",
        online: "دفع إلكتروني",
      },
      screenshotStatus: {
        received: "تم استلام إيصال الدفع",
        notReceived: "لم يتم إرفاق إيصال",
      },
    },
    dailySummary: {
      subject: "الملخص اليومي — {date}",
      heading: "ملخص العمليات اليومي",
      subtitle: "تقرير نهاية اليوم لـ {hotel}.",
      dateLabel: "التاريخ",
      ordersCountLabel: "إجمالي الطلبات",
      totalSalesLabel: "إجمالي المبيعات",
      averageOrderLabel: "متوسط قيمة الطلب",
      paymentSplitHeading: "تفاصيل الدفع",
      codLabel: "عند الاستلام",
      onlineLabel: "إلكتروني",
      cancelledRejectedLabel: "ملغى / مرفوض",
      topItemsHeading: "أكثر 3 أصناف مبيعاً",
      noTopItems: "لا توجد أصناف مباعة",
      soldQtySuffix: "مباع",
      viewDashboardButton: "فتح لوحة التحكم",
      footerNote: "يصلك هذا البريد لأن الملخص اليومي مفعل في الإعدادات.",
    },
    testEmail: {
      subject: "رسالة اختبار من {hotel}",
      heading: "تم التحقق من إعدادات البريد",
      body: "هذه رسالة اختبار تؤكد إمكانية إرسال تنبيهات الطلبات إلى المالك من الخادم.",
      button: "فتح لوحة التحكم",
      footerNote: "تم الإرسال باستخدام إعدادات SMTP الخاصة بك.",
    },
  },
  "ur-Latn": {
    newOrder: {
      subject: "Naya order #{number}",
      heading: "Naya order masool hua",
      subtitle: "WhatsApp par ek naya order aap ke jaizay ka muntazir hai.",
      orderNumberLabel: "Order",
      customerLabel: "Gahak",
      orderTypeLabel: "Order ki qism",
      paymentLabel: "Adaigi",
      itemsHeading: "Items",
      totalLabel: "Kul raqam",
      viewOrderButton: "Order dekhein",
      footerNote: "Yeh email is liye bheji gayi hai kyunki Settings mein naye order ki email alerts on hain.",
      orderTypes: {
        delivery: "Delivery",
        dine_in: "Dine-in",
        pickup: "Pickup",
      },
      paymentMethods: {
        cod: "Cash on Delivery (COD)",
        online: "Online adaigi",
      },
      screenshotStatus: {
        received: "Screenshot masool hua",
        notReceived: "Screenshot nahi mila",
      },
    },
    dailySummary: {
      subject: "Rozana khulasa — {date}",
      heading: "Din bhar ka khulasa",
      subtitle: "{hotel} ki aaj ki report.",
      dateLabel: "Tareekh",
      ordersCountLabel: "Kul orders",
      totalSalesLabel: "Kul bikri",
      averageOrderLabel: "Ausat order raqam",
      paymentSplitHeading: "Adaigi ki tafseel",
      codLabel: "COD",
      onlineLabel: "Online",
      cancelledRejectedLabel: "Mansookh / radd shuda",
      topItemsHeading: "Top 3 items",
      noTopItems: "Koi item nahi bika",
      soldQtySuffix: "bikey",
      viewDashboardButton: "Dashboard kholein",
      footerNote: "Yeh email is liye bheji gayi hai kyunki Settings mein daily summary on hai.",
    },
    testEmail: {
      subject: "{hotel} se test email",
      heading: "SMTP settings durust hain",
      body: "Yeh ek test email hai jo tasdeeq karti hai ke owner alerts server se sahi ja rahi hain.",
      button: "Dashboard kholein",
      footerNote: "Aap ki SMTP settings se bheji gayi.",
    },
  },
};

export function normalizeEmailLanguage(language?: string | null): SupportedLanguage {
  if (language === "ar") return "ar";
  if (language === "ur-Latn" || language === "ur") return "ur-Latn";
  return "en";
}

export function formatEmailTemplate(
  template: string,
  params: Record<string, string | number>
): string {
  return template.replace(/\{(\w+)\}/g, (_m, key: string) =>
    params[key] !== undefined ? String(params[key]) : ""
  );
}
