export interface WhatsappClientCredentials {
  phoneNumberId: string;
  accessToken: string;
}

export interface SendFreeformBase extends WhatsappClientCredentials {
  to: string;
  lastInboundAt: Date | null;
  restaurantId?: string;
  customerId?: string;
}

export interface SendTextInput extends SendFreeformBase {
  body: string;
  previewUrl?: boolean;
}

export interface ReplyButtonOption {
  id: string;
  title: string;
}

export interface SendButtonsInput extends SendFreeformBase {
  body: string;
  buttons: ReplyButtonOption[];
  headerText?: string;
  footerText?: string;
}

export interface ListRowOption {
  id: string;
  title: string;
  description?: string;
}

export interface ListSectionOption {
  title?: string;
  rows: ListRowOption[];
}

export interface SendListInput extends SendFreeformBase {
  body: string;
  buttonText: string;
  sections: ListSectionOption[];
  headerText?: string;
  footerText?: string;
}

export interface MarkAsReadInput extends WhatsappClientCredentials {
  waMessageId: string;
}

export interface DownloadMediaInput {
  accessToken: string;
  mediaId: string;
}

export type WhatsappSendResult =
  | {
      status: "sent";
      waMessageId: string;
    }
  | {
      status: "window_closed";
    };

export interface DownloadedMedia {
  buffer: Buffer;
  mimeType: string;
  sha256?: string;
  fileSize?: number;
}

export interface IWhatsappClient {
  sendText(input: SendTextInput): Promise<WhatsappSendResult>;
  sendButtons(input: SendButtonsInput): Promise<WhatsappSendResult>;
  sendList(input: SendListInput): Promise<WhatsappSendResult>;
  markAsRead(input: MarkAsReadInput): Promise<{ success: boolean }>;
  downloadMedia(input: DownloadMediaInput): Promise<DownloadedMedia>;
}
