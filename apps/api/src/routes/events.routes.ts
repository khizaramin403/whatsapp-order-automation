import { Router } from "express";
import { eventsController } from "../controllers/events.controller";
import { authenticate, tenant } from "../middleware/auth";
import { eventsLimiter } from "../middleware/rateLimiter";

export const eventsRouter = Router();

eventsRouter.get("/", authenticate, tenant, eventsLimiter, eventsController.streamEvents);

export default eventsRouter;
