import { Router } from "express";
import { Resend } from "resend";
import { z } from "zod";
import { sensitiveOperationsLimiter } from "../middleware/rateLimiter";
import { logger } from "../utils/logger";
import { ADMIN_EMAIL } from "../config/constants";

const router = Router();

// Same verified sender as every other Claritiy email. The old sender was Resend's sandbox address,
// which only delivers to the Resend account's own inbox, so website enquiries could be lost.
// Replies go straight to the visitor.
const FROM = process.env.RESEND_FROM_EMAIL || "Claritiy Voice <notifications@claritiy.com>";
const TO = process.env.CONTACT_TO_EMAIL || ADMIN_EMAIL;

const ContactSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120, "Name is too long"),
  email: z.string().trim().max(254).email("Invalid email address"),
  message: z.string().trim().min(1, "Message is required").max(5000, "Message is too long (5,000 characters max)"),
});

router.post("/", sensitiveOperationsLimiter, async (req, res) => {
  const parsed = ContactSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }
  const data = parsed.data;

  if (!process.env.RESEND_API_KEY) {
    // Never pretend a website enquiry was sent: only local development may simulate it.
    if (process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test") {
      res.status(200).json({ success: true, message: "Message sent (simulated: no email key in this environment)" });
      return;
    }
    logger.error("[ADMIN_ALERT][CONTACT] RESEND_API_KEY is not set: a website enquiry could not be delivered");
    res.status(503).json({ error: "We could not send your message right now. Please email us or reach out on WhatsApp." });
    return;
  }

  try {
    const result = await new Resend(process.env.RESEND_API_KEY).emails.send({
      from: FROM,
      to: TO,
      replyTo: data.email,
      subject: `New Contact Us Submission from ${data.name.replace(/[\r\n]+/g, " ")}`,
      text: `Name: ${data.name}\nEmail: ${data.email}\n\nMessage:\n${data.message}`,
    });
    if (result.error) {
      logger.error("[CONTACT] email provider refused the enquiry", { error: result.error.message || String(result.error) });
      res.status(502).json({ error: "We could not send your message right now. Please try again or reach out on WhatsApp." });
      return;
    }
    res.status(200).json({ success: true });
  } catch (error: any) {
    logger.error("[CONTACT] enquiry could not be sent", { error: error?.message || String(error) });
    res.status(500).json({ error: "We could not send your message right now. Please try again or reach out on WhatsApp." });
  }
});

export default router;
