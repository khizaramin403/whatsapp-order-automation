export class WhatsappValidationError extends Error {
  public readonly retryable = false;

  constructor(message: string) {
    super(message);
    this.name = "WhatsappValidationError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class WhatsappTokenError extends Error {
  public readonly retryable = false;
  public readonly statusCode: number;
  public readonly metaCode?: number;

  constructor(message: string, statusCode = 401, metaCode?: number) {
    super(message);
    this.name = "WhatsappTokenError";
    this.statusCode = statusCode;
    this.metaCode = metaCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class WhatsappPermanentError extends Error {
  public readonly retryable = false;
  public readonly statusCode: number;
  public readonly metaCode?: number;

  constructor(message: string, statusCode = 400, metaCode?: number) {
    super(message);
    this.name = "WhatsappPermanentError";
    this.statusCode = statusCode;
    this.metaCode = metaCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class WhatsappTransientError extends Error {
  public readonly retryable = true;
  public readonly statusCode?: number;
  public readonly metaCode?: number;

  constructor(message: string, statusCode?: number, metaCode?: number) {
    super(message);
    this.name = "WhatsappTransientError";
    this.statusCode = statusCode;
    this.metaCode = metaCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
