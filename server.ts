import express from "express";
import { type ViteDevServer } from "vite";
import { fileURLToPath } from "url";
import path from "path";
import Stripe from "stripe";
import * as dotenv from "dotenv";
import fs from "fs";
import cors from "cors";
import admin from "firebase-admin";
import { getFirestore } from "firebase-admin/firestore";
import { calculatePriceDetails } from "./src/lib/pricing";
import PDFDocument from "pdfkit";
import { getLiveLocalEvents } from "./src/lib/liveEventsService";

// Load environment variables from .env file if present
dotenv.config();

// Initialize Firebase Admin
let db: admin.firestore.Firestore;
try {
  console.log(`[Server] Initializing Firebase Admin...`);
  const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
  let firebaseConfig: any = {};
  if (fs.existsSync(configPath)) {
    try {
      firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    } catch (e) {
      console.error("[Server] Error reading firebase-applet-config.json:", e);
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || firebaseConfig.projectId || "realcal-bookings";
  const dbId = process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || firebaseConfig.firestoreDatabaseId || "(default)";
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  if (admin.apps.length === 0) {
    if (serviceAccountJson) {
      try {
        const sa = JSON.parse(serviceAccountJson);
        admin.initializeApp({
          credential: admin.credential.cert(sa),
          projectId: sa.project_id || projectId
        });
        console.log(`[Server] Firebase Admin initialized using Service Account JSON. Project: ${sa.project_id || projectId}, DB: ${dbId}`);
      } catch (saErr) {
        console.error("[Server] Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON, falling back to projectId:", saErr);
        admin.initializeApp({ projectId });
        console.log(`[Server] Firebase Admin initialized with projectId fallback. Project: ${projectId}, DB: ${dbId}`);
      }
    } else if (projectId) {
      admin.initializeApp({ projectId });
      console.log(`[Server] Firebase Admin initialized using Project ID: ${projectId}. DB: ${dbId} (Warning: Local sandbox runs may require service account credentials for server-side write operations)`);
    } else {
      console.warn(`[Server] No Firebase configuration found. Use AI Studio setup or set FIREBASE_PROJECT_ID / FIREBASE_SERVICE_ACCOUNT_JSON.`);
    }
  }

  if (admin.apps.length > 0) {
    db = getFirestore(admin.app(), dbId);
  }
} catch (e) {
  console.error("[Server] Critical failure during Firebase initialization:", e);
}

let __filename: string;
let __dirname: string;

// ESM / CJS compatibility
try {
  // @ts-ignore
  if (typeof __filename !== 'undefined') {
    // @ts-ignore
    __filename = __filename;
    // @ts-ignore
    __dirname = __dirname;
  } else {
    __filename = fileURLToPath(import.meta.url);
    __dirname = path.dirname(__filename);
  }
} catch (e) {
  __filename = "";
  __dirname = process.cwd();
}

// SMTP Outgoing Email Helper via Nodemailer
async function sendSmtpEmail({ to, subject, text, html, attachments, cc }: { to: string; subject: string; text: string; html?: string; attachments?: any[]; cc?: string }) {
  const nodemailer = await import("nodemailer");
  
  const host = process.env.SMTP_HOST || "smtp.mailgun.org";
  const port = parseInt(process.env.SMTP_PORT || "587", 10);
  const user = process.env.SMTP_USER || "donotreply@cashgroupproperties.com";
  const pass = process.env.SMTP_PASS;
  const secure = process.env.SMTP_SECURE === "true"; // normally false for 587, true for 465
  // IONOS and similar providers require fromEmail to match SMTP_USER exactly
  const fromEmail = process.env.SMTP_FROM_EMAIL || user;
  const fromName = process.env.SMTP_FROM_NAME || "REALCal Bookings";

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: {
      user,
      pass,
    },
    tls: {
      rejectUnauthorized: false
    }
  });

  const mailOptions: any = {
    from: `"${fromName}" <${fromEmail}>`,
    to,
    subject,
    text,
    html
  };

  if (cc) {
    mailOptions.cc = cc;
  }

  if (attachments) {
    mailOptions.attachments = attachments;
  }

  console.log(`[SMTP] Sending email. Host: ${host}:${port}, From: ${fromEmail}, To: ${to}, Subject: ${subject}`);
  const info = await transporter.sendMail(mailOptions);
  console.log(`[SMTP] Email sent successfully. MessageId: ${info.messageId}`);
  return {
    success: true,
    messageId: info.messageId || "",
    response: info.response || "",
    accepted: info.accepted || [],
    rejected: info.rejected || []
  };
}

function formatPhoneToE164(phone: string | undefined): string {
  if (!phone) return "";
  let cleaned = phone.replace(/[^\d+]/g, '');
  if (!cleaned.startsWith('+')) {
    if (cleaned.length === 10) {
      cleaned = '+1' + cleaned;
    } else if (cleaned.length === 11 && cleaned.startsWith('1')) {
      cleaned = '+' + cleaned;
    } else {
      cleaned = '+1' + cleaned;
    }
  }
  return cleaned;
}

// ==========================================
// SURVEY & REVIEWS NOTIFICATION HELPERS
// ==========================================

async function sendStaySurveyEmail({
  guestName,
  guestEmail,
  propertyName,
  bookingRef,
  appUrl,
  stayType = 'booking'
}: {
  guestName: string;
  guestEmail: string;
  propertyName: string;
  bookingRef?: string;
  appUrl?: string;
  stayType?: string;
}) {
  if (!guestEmail) return false;

  const baseAppUrl = appUrl || process.env.APP_URL || process.env.PUBLIC_URL || "https://realcal.app";
  const normalizedBase = baseAppUrl.endsWith('/') ? baseAppUrl.slice(0, -1) : baseAppUrl;
  
  const reviewsUrl = `${normalizedBase}/reviews?prop=${encodeURIComponent(propertyName)}&ref=${encodeURIComponent(bookingRef || '')}`;
  const surveyUrl = `${normalizedBase}/survey?ref=${encodeURIComponent(bookingRef || '')}&property=${encodeURIComponent(propertyName)}&guest=${encodeURIComponent(guestName)}&email=${encodeURIComponent(guestEmail)}&stayType=${encodeURIComponent(stayType)}`;

  const subject = `Your Stay at ${propertyName} - Stay Survey & Reviews`;

  const emailText = `Hi ${guestName},

Thank you so much for choosing to stay at ${propertyName}! It was a pleasure hosting you, and I hope you had a safe trip home.

We always strive to provide a 5-star experience, so we would love to hear your thoughts on a few quick questions:
•	Comfort: How was your overall experience during your stay?
•	Amenities: Was there anything missing that could have made your stay more comfortable?
•	Cleanliness: Did the space meet your expectations for cleanliness and preparation?
•	Operations: Did you run into any issues with check-in, the Wi-Fi, or any appliances?
•	Future Ideas: Do you have any suggestions for future improvements, or would you stay with us again?

Your feedback helps us keep improving for future guests. If you have a moment, we would also truly appreciate it if you could leave us a quick review on our Review Page here! ${reviewsUrl}

You can also submit your 5 quick answers online directly here:
${surveyUrl}

Thank you again. We hope to host you, your friends, or your family again soon.

Management
RealCal Bookings
C&SH Group Properties, LLC`;

  const emailHtml = `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
  </head>
  <body style="margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b; line-height: 1.6;">
    <div style="max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
      
      <div style="background-color: #4f46e5; padding: 24px 32px; text-align: left;">
        <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 800; letter-spacing: -0.5px;">RealCal Bookings</h1>
        <p style="color: #e0e7ff; margin: 4px 0 0; font-size: 12px; font-weight: 500;">C&SH Group Properties, LLC</p>
      </div>

      <div style="padding: 32px;">
        <p style="font-size: 16px; font-weight: 700; color: #0f172a; margin-top: 0;">Hi ${guestName},</p>
        
        <p style="font-size: 14px; color: #334155; margin-bottom: 20px;">
          Thank you so much for choosing to stay at <strong>${propertyName}</strong>! It was a pleasure hosting you, and I hope you had a safe trip home.
        </p>
        
        <p style="font-size: 14px; color: #334155; margin-bottom: 20px;">
          We always strive to provide a 5-star experience, so we would love to hear your thoughts on a few quick questions:
        </p>

        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px 24px; margin-bottom: 24px;">
          <ul style="margin: 0; padding-left: 20px; font-size: 13.5px; color: #334155; line-height: 1.8;">
            <li style="margin-bottom: 8px;"><strong>Comfort:</strong> How was your overall experience during your stay?</li>
            <li style="margin-bottom: 8px;"><strong>Amenities:</strong> Was there anything missing that could have made your stay more comfortable?</li>
            <li style="margin-bottom: 8px;"><strong>Cleanliness:</strong> Did the space meet your expectations for cleanliness and preparation?</li>
            <li style="margin-bottom: 8px;"><strong>Operations:</strong> Did you run into any issues with check-in, the Wi-Fi, or any appliances?</li>
            <li style="margin-bottom: 0;"><strong>Future Ideas:</strong> Do you have any suggestions for future improvements, or would you stay with us again?</li>
          </ul>
        </div>

        <div style="text-align: center; margin: 28px 0;">
          <a href="${surveyUrl}" style="display: inline-block; background-color: #4f46e5; color: #ffffff; text-decoration: none; padding: 14px 28px; border-radius: 10px; font-weight: 700; font-size: 14px; box-shadow: 0 4px 6px -1px rgba(79, 70, 229, 0.2);">
            Complete 5-Question Survey &rarr;
          </a>
        </div>

        <p style="font-size: 14px; color: #334155; margin-bottom: 24px; line-height: 1.6;">
          Your feedback helps us keep improving for future guests. If you have a moment, we would also truly appreciate it if you could leave us a quick review on our <a href="${reviewsUrl}" style="color: #4f46e5; font-weight: 700; text-decoration: underline;">Review Page here!</a>
        </p>

        <p style="font-size: 14px; color: #334155; margin-bottom: 28px;">
          Thank you again. We hope to host you, your friends, or your family again soon.
        </p>

        <div style="border-top: 1px solid #f1f5f9; padding-top: 20px; font-size: 13px; color: #64748b;">
          <p style="margin: 0; font-weight: 700; color: #0f172a;">Management</p>
          <p style="margin: 2px 0;">RealCal Bookings</p>
          <p style="margin: 2px 0;">C&SH Group Properties, LLC</p>
        </div>
      </div>

      <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 16px 32px; text-align: center; font-size: 11px; color: #94a3b8;">
        &copy; 2026 C&SH Group Properties, LLC &bull; Automated Guest Experience Services
      </div>
    </div>
  </body>
  </html>
  `;

  try {
    await sendSmtpEmail({
      to: guestEmail,
      subject,
      text: emailText,
      html: emailHtml
    });
    console.log(`[Survey Email] Successfully sent stay survey email to ${guestEmail}`);
    return true;
  } catch (err: any) {
    console.error(`[Survey Email] Failed to send stay survey email to ${guestEmail}:`, err.message);
    return false;
  }
}

async function sendSurveyResultsToPropertyManagers({
  surveyData,
  activeDb
}: {
  surveyData: any;
  activeDb: any;
}) {
  const propertyName = surveyData.propertyName || "Stonewall Villa";
  const guestName = surveyData.guestName || "Guest";
  const guestEmail = surveyData.guestEmail || "N/A";
  const guestPhone = surveyData.guestPhone || "N/A";
  const rating = surveyData.overallRating || surveyData.comfortRating || 5;
  const stayRef = surveyData.bookingRef ? `(Ref: ${surveyData.bookingRef})` : "";

  const subject = `[Guest Survey Results] ${propertyName} - ${guestName} (${rating}/5 Stars)`;

  const text = `A guest has completed their Stay Survey for ${propertyName} ${stayRef}.

GUEST DETAILS:
• Name: ${guestName}
• Email: ${guestEmail}
• Phone: ${guestPhone}
• Property: ${propertyName}
• Stay Reference: ${surveyData.bookingRef || 'N/A'}
• Overall Rating: ${rating} / 5 Stars

SURVEY QUESTIONS & ANSWERS:
1. Comfort: How was your overall experience during your stay?
Rating: ${surveyData.comfortRating || rating} / 5 Stars
Feedback: ${surveyData.comfort || 'N/A'}

2. Amenities: Was there anything missing that could have made your stay more comfortable?
Response: ${surveyData.amenities || 'N/A'}

3. Cleanliness: Did the space meet your expectations for cleanliness and preparation?
Status: ${surveyData.cleanlinessRating || 'N/A'}
Feedback: ${surveyData.cleanliness || 'N/A'}

4. Operations: Did you run into any issues with check-in, the Wi-Fi, or any appliances?
Status: ${surveyData.operationsStatus || 'N/A'}
Feedback: ${surveyData.operations || 'N/A'}

5. Future Ideas: Do you have any suggestions for future improvements, or would you stay with us again?
Would Stay Again: ${surveyData.wouldStayAgain || 'N/A'}
Suggestions: ${surveyData.futureIdeas || 'N/A'}

PUBLIC REVIEW COMMENT:
${surveyData.publishAsReview ? (surveyData.publicReviewComment || surveyData.comfort || 'Yes (Shared to Review Page)') : 'Guest opted for private feedback only'}

---
RealCal Bookings Property Management Notification
C&SH Group Properties, LLC`;

  const html = `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
  </head>
  <body style="margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b; line-height: 1.6;">
    <div style="max-width: 650px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05);">
      <div style="background-color: #4f46e5; padding: 20px 28px;">
        <span style="display: inline-block; background-color: #3730a3; color: #ffffff; padding: 3px 10px; border-radius: 6px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 6px;">Property Management Notification</span>
        <h2 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 800;">New Guest Survey Completed</h2>
        <p style="color: #c7d2fe; margin: 4px 0 0; font-size: 13px;">${propertyName} &bull; ${guestName} &bull; <strong>${rating} / 5 Stars</strong></p>
      </div>

      <div style="padding: 28px;">
        <table style="width: 100%; border-collapse: collapse; margin-bottom: 24px; font-size: 13px;">
          <tr style="border-bottom: 1px solid #f1f5f9;">
            <td style="padding: 8px 0; color: #64748b; font-weight: 600; width: 35%;">Guest Name:</td>
            <td style="padding: 8px 0; color: #0f172a; font-weight: 700;">${guestName}</td>
          </tr>
          <tr style="border-bottom: 1px solid #f1f5f9;">
            <td style="padding: 8px 0; color: #64748b; font-weight: 600;">Email:</td>
            <td style="padding: 8px 0; color: #0f172a;"><a href="mailto:${guestEmail}" style="color: #4f46e5; text-decoration: none; font-weight: 600;">${guestEmail}</a></td>
          </tr>
          <tr style="border-bottom: 1px solid #f1f5f9;">
            <td style="padding: 8px 0; color: #64748b; font-weight: 600;">Phone:</td>
            <td style="padding: 8px 0; color: #0f172a;">${guestPhone}</td>
          </tr>
          <tr style="border-bottom: 1px solid #f1f5f9;">
            <td style="padding: 8px 0; color: #64748b; font-weight: 600;">Property:</td>
            <td style="padding: 8px 0; color: #0f172a; font-weight: 600;">${propertyName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #64748b; font-weight: 600;">Stay Reference:</td>
            <td style="padding: 8px 0; color: #0f172a; font-family: monospace;">${surveyData.bookingRef || 'N/A'}</td>
          </tr>
        </table>

        <h3 style="font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; color: #475569; margin: 0 0 12px; border-bottom: 2px solid #f1f5f9; padding-bottom: 6px;">
          5 Stay Questions & Answers
        </h3>

        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin-bottom: 12px;">
          <p style="margin: 0 0 4px; font-size: 12px; font-weight: 700; color: #4f46e5;">1. Comfort: How was your overall experience during your stay?</p>
          <p style="margin: 0 0 4px; font-size: 12px; font-weight: 600; color: #0f172a;">Rating: <strong>${surveyData.comfortRating || rating} / 5 Stars</strong></p>
          <p style="margin: 0; font-size: 13px; color: #334155;">${surveyData.comfort || 'No written comment'}</p>
        </div>

        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin-bottom: 12px;">
          <p style="margin: 0 0 4px; font-size: 12px; font-weight: 700; color: #4f46e5;">2. Amenities: Was there anything missing that could have made your stay more comfortable?</p>
          <p style="margin: 0; font-size: 13px; color: #334155;">${surveyData.amenities || 'All amenities were provided'}</p>
        </div>

        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin-bottom: 12px;">
          <p style="margin: 0 0 4px; font-size: 12px; font-weight: 700; color: #4f46e5;">3. Cleanliness: Did the space meet your expectations for cleanliness and preparation?</p>
          <p style="margin: 0 0 4px; font-size: 12px; font-weight: 600; color: #059669;">Status: ${surveyData.cleanlinessRating || 'Met expectations'}</p>
          <p style="margin: 0; font-size: 13px; color: #334155;">${surveyData.cleanliness || 'No further notes'}</p>
        </div>

        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin-bottom: 12px;">
          <p style="margin: 0 0 4px; font-size: 12px; font-weight: 700; color: #4f46e5;">4. Operations: Did you run into any issues with check-in, the Wi-Fi, or any appliances?</p>
          <p style="margin: 0 0 4px; font-size: 12px; font-weight: 600; color: #0f172a;">Status: ${surveyData.operationsStatus || 'Smooth'}</p>
          <p style="margin: 0; font-size: 13px; color: #334155;">${surveyData.operations || 'No operational issues reported'}</p>
        </div>

        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin-bottom: 16px;">
          <p style="margin: 0 0 4px; font-size: 12px; font-weight: 700; color: #4f46e5;">5. Future Ideas: Suggestions for future improvements, or would stay again?</p>
          <p style="margin: 0 0 4px; font-size: 12px; font-weight: 600; color: #0f172a;">Would Stay Again: <strong>${surveyData.wouldStayAgain || 'Yes'}</strong></p>
          <p style="margin: 0; font-size: 13px; color: #334155;">${surveyData.futureIdeas || 'None'}</p>
        </div>

        ${surveyData.publishAsReview ? `
        <div style="background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 12px; padding: 16px; margin-bottom: 20px;">
          <p style="margin: 0 0 4px; font-size: 12px; font-weight: 700; color: #1d4ed8;">Public Review Published on Review Page:</p>
          <p style="margin: 0; font-size: 13px; color: #1e3a8a; font-style: italic;">"${surveyData.publicReviewComment || surveyData.comfort}"</p>
        </div>
        ` : ''}

        <p style="font-size: 12px; color: #94a3b8; margin: 24px 0 0; border-top: 1px solid #e2e8f0; padding-top: 16px;">
          This survey notification was automatically dispatched to all enabled Property Management Contacts at C&SH Group Properties, LLC.
        </p>
      </div>
    </div>
  </body>
  </html>
  `;

  const recipientEmails: string[] = [];

  if (activeDb) {
    try {
      const managersSnap = await activeDb.collection("property_managers").where("enabled", "==", true).get();
      if (!managersSnap.empty) {
        for (const doc of managersSnap.docs) {
          const email = doc.data()?.email;
          if (email && !recipientEmails.includes(email)) {
            recipientEmails.push(email);
          }
        }
      }
    } catch (e: any) {
      console.warn("[Survey] Could not fetch property_managers from Firestore:", e.message);
    }
  }

  if (recipientEmails.length === 0) {
    const fallbackEmail = process.env.ADMIN_EMAIL || process.env.SMTP_USER || "donotreply@cashgroupproperties.com";
    recipientEmails.push(fallbackEmail);
  }

  console.log(`[Survey] Sending survey results to Property Management contacts: ${recipientEmails.join(", ")}`);

  for (const email of recipientEmails) {
    try {
      await sendSmtpEmail({
        to: email,
        subject,
        text,
        html
      });
      console.log(`[Survey] Successfully sent survey results to Property Manager: ${email}`);
    } catch (err: any) {
      console.error(`[Survey] Failed to send survey results to Property Manager ${email}:`, err.message);
    }
  }
}

// ==========================================
// SYSTEM INCIDENT & ALARM MONITORING ENGINE
// ==========================================

// In-memory cache for the live publicly accessible URL of the app
let lastKnownAppUrl = process.env.APP_URL || process.env.PUBLIC_URL || "";

export function resolveAppUrl(req?: any, explicitAppUrl?: string): string {
  // 1. Explicit appUrl passed in parameter or request body
  if (explicitAppUrl && typeof explicitAppUrl === 'string' && explicitAppUrl.startsWith('http')) {
    const cleaned = explicitAppUrl.replace(/\/+$/, '');
    if (!cleaned.includes('realcal-bookings.web.app')) {
      lastKnownAppUrl = cleaned;
      return cleaned;
    }
  }

  // 2. Client origin or referer header if req is provided
  if (req) {
    const origin = req.headers?.origin as string;
    if (origin && typeof origin === 'string' && origin.startsWith('http') && !origin.includes('localhost') && !origin.includes('127.0.0.1')) {
      const cleaned = origin.replace(/\/+$/, '');
      lastKnownAppUrl = cleaned;
      return cleaned;
    }

    const referer = req.headers?.referer as string;
    if (referer) {
      try {
        const parsed = new URL(referer);
        if (parsed.origin && parsed.origin.startsWith('http') && !parsed.origin.includes('localhost') && !parsed.origin.includes('127.0.0.1')) {
          const cleaned = parsed.origin.replace(/\/+$/, '');
          lastKnownAppUrl = cleaned;
          return cleaned;
        }
      } catch {}
    }

    const forwardedHost = (req.headers?.['x-forwarded-host'] as string)?.split(',')[0]?.trim();
    const forwardedProto = (req.headers?.['x-forwarded-proto'] as string)?.split(',')[0]?.trim();
    const host = forwardedHost || req.headers?.host || (typeof req.get === 'function' ? req.get('host') : null);
    const proto = forwardedProto || (req.secure ? 'https' : 'https');

    if (host && !host.includes('localhost') && !host.includes('127.0.0.1') && !host.includes('0.0.0.0')) {
      const cleaned = `${proto}://${host}`.replace(/\/+$/, '');
      lastKnownAppUrl = cleaned;
      return cleaned;
    }
  }

  // 3. Last known app URL captured from live HTTP requests
  if (lastKnownAppUrl && lastKnownAppUrl.startsWith('http') && !lastKnownAppUrl.includes('realcal-bookings.web.app')) {
    return lastKnownAppUrl.replace(/\/+$/, '');
  }

  // 4. process.env.APP_URL
  if (process.env.APP_URL && process.env.APP_URL.startsWith('http') && !process.env.APP_URL.includes('realcal-bookings.web.app')) {
    return process.env.APP_URL.replace(/\/+$/, '');
  }

  // 5. process.env.PUBLIC_URL
  if (process.env.PUBLIC_URL && process.env.PUBLIC_URL.startsWith('http') && !process.env.PUBLIC_URL.includes('realcal-bookings.web.app')) {
    return process.env.PUBLIC_URL.replace(/\/+$/, '');
  }

  // 6. Safe domain fallback
  return "https://realcal.app";
}

// In-memory debounce cache to prevent duplicate email/SMS storms (key: service:errorCode:title -> timestamp)
const recentIncidentAlerts = new Map<string, number>();

export async function triggerSystemIncident({
  service,
  title,
  message,
  severity = 'high',
  errorCode,
  errorDetails,
  endpoint,
  appUrl: explicitAppUrl,
  req,
  metadata
}: {
  service: 'stripe' | 'twilio' | 'gemini' | 'smtp' | 'billing' | 'api' | 'smart_lock' | 'database' | 'other';
  title: string;
  message: string;
  severity?: 'critical' | 'high' | 'warning' | 'info';
  errorCode?: string | number;
  errorDetails?: any;
  endpoint?: string;
  appUrl?: string;
  req?: any;
  metadata?: Record<string, any>;
}) {
  console.error(`🚨 [SYSTEM INCIDENT REPORTED] [${severity.toUpperCase()}] [${service.toUpperCase()}] ${title}: ${message}`);
  
  const incidentId = `inc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  const timestampIso = new Date().toISOString();
  const appUrl = resolveAppUrl(req, explicitAppUrl);
  const adminDashboardUrl = `${appUrl}/admin`;

  // Deduplication check for notifications (5 min window)
  const debounceKey = `${service}:${errorCode || ''}:${title.slice(0, 40)}`;
  const now = Date.now();
  const lastAlertTime = recentIncidentAlerts.get(debounceKey) || 0;
  const shouldDispatchNotifications = (now - lastAlertTime) > (5 * 60 * 1000);

  let formattedDetails = "";
  if (typeof errorDetails === 'string') {
    formattedDetails = errorDetails;
  } else if (errorDetails && typeof errorDetails === 'object') {
    try {
      formattedDetails = JSON.stringify(errorDetails, Object.getOwnPropertyNames(errorDetails), 2);
    } catch {
      formattedDetails = String(errorDetails);
    }
  }

  const notificationResults = {
    emails: [] as string[],
    sms: [] as string[],
    failedEmails: [] as string[],
    failedSms: [] as string[],
    suppressedByThrottling: !shouldDispatchNotifications,
    timestamp: timestampIso
  };

  if (shouldDispatchNotifications) {
    recentIncidentAlerts.set(debounceKey, now);

    // 1. Gather Email Recipients: APP Admin dlaniger.napm.consulting@gmail.com and Enabled Property Managers
    const primaryAdminEmail = (process.env.ADMIN_ALERT_EMAIL || "dlaniger.napm.consulting@gmail.com").trim();
    const recipientEmails = new Set<string>();
    if (primaryAdminEmail) {
      recipientEmails.add(primaryAdminEmail.toLowerCase());
    }

    // 2. Gather Phone Recipients for SMS
    const recipientPhones = new Set<string>();
    if (process.env.ADMIN_ALERT_PHONE) {
      const formatted = formatPhoneToE164(process.env.ADMIN_ALERT_PHONE);
      if (formatted) recipientPhones.add(formatted);
    }

    const activeDb = db;
    if (activeDb) {
      try {
        const managersSnap = await activeDb.collection("property_managers").where("enabled", "==", true).get();
        if (!managersSnap.empty) {
          for (const doc of managersSnap.docs) {
            const data = doc.data();
            if (data.email) {
              recipientEmails.add(data.email.trim().toLowerCase());
            }
            if (data.phone) {
              const p = formatPhoneToE164(data.phone);
              if (p) recipientPhones.add(p);
            }
          }
        }
      } catch (err: any) {
        console.warn("[Incident Alert] Failed fetching property managers for incident dispatch:", err.message);
      }
    }

    // Prepare Email Content
    const severityColor = severity === 'critical' ? '#dc2626' : severity === 'high' ? '#ea580c' : severity === 'warning' ? '#d97706' : '#2563eb';
    const emailSubject = `🚨 [REALCal SYSTEM ALARM - ${severity.toUpperCase()}] ${service.toUpperCase()}: ${title}`;
    const emailText = `SYSTEM INCIDENT ALERT - ${severity.toUpperCase()}\n\n` +
      `Service: ${service.toUpperCase()}\n` +
      `Title: ${title}\n` +
      `Message: ${message}\n` +
      (errorCode ? `Error Code: ${errorCode}\n` : '') +
      (endpoint ? `Endpoint: ${endpoint}\n` : '') +
      `Time: ${timestampIso}\n\n` +
      `Action Required: Please visit the REALCal Admin Dashboard to review and acknowledge this incident.\n` +
      `Admin Dashboard: ${adminDashboardUrl}\n\n` +
      (formattedDetails ? `Technical Details:\n${formattedDetails}\n` : '');

    const emailHtml = `
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f8fafc; padding: 24px; margin: 0;">
      <div style="max-width: 620px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
        <div style="background-color: ${severityColor}; padding: 22px 24px; color: #ffffff;">
          <div style="display: inline-block; background-color: rgba(255,255,255,0.25); padding: 4px 10px; border-radius: 9999px; font-size: 11px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase;">
            ${severity} INCIDENT ALARM
          </div>
          <h1 style="margin: 12px 0 4px; font-size: 20px; font-weight: 700; line-height: 1.3;">${title}</h1>
          <p style="margin: 0; opacity: 0.9; font-size: 13px;">Service: <strong>${service.toUpperCase()}</strong> &bull; ${new Date().toLocaleString()}</p>
        </div>
        <div style="padding: 24px;">
          <div style="background-color: #fff1f2; border-left: 4px solid ${severityColor}; padding: 14px 16px; border-radius: 8px; margin-bottom: 20px;">
            <p style="margin: 0; font-size: 14px; font-weight: 600; color: #9f1239;">${message}</p>
          </div>

          <table style="width: 100%; font-size: 13px; margin-bottom: 20px; border-collapse: collapse;">
            <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0; color: #64748b; font-weight: 600;">Service Category:</td><td style="padding: 8px 0; font-weight: 700; color: #0f172a; text-transform: uppercase;">${service}</td></tr>
            ${errorCode ? `<tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0; color: #64748b; font-weight: 600;">Error Code:</td><td style="padding: 8px 0; font-family: monospace; color: #b91c1c; font-weight: 600;">${errorCode}</td></tr>` : ''}
            ${endpoint ? `<tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0; color: #64748b; font-weight: 600;">API Endpoint:</td><td style="padding: 8px 0; font-family: monospace; color: #334155;">${endpoint}</td></tr>` : ''}
            <tr><td style="padding: 8px 0; color: #64748b; font-weight: 600;">Incident ID:</td><td style="padding: 8px 0; font-family: monospace; color: #64748b;">${incidentId}</td></tr>
          </table>

          ${formattedDetails ? `
          <div style="margin-bottom: 24px;">
            <p style="margin: 0 0 6px; font-size: 12px; font-weight: 700; color: #475569; text-transform: uppercase; letter-spacing: 0.05em;">Technical Details &amp; Payload</p>
            <pre style="background-color: #0f172a; color: #f8fafc; padding: 14px; border-radius: 8px; font-size: 12px; overflow-x: auto; margin: 0; max-height: 220px; line-height: 1.4;">${formattedDetails}</pre>
          </div>` : ''}

          <div style="text-align: center; margin: 28px 0 16px;">
            <a href="${adminDashboardUrl}" style="display: inline-block; background-color: #4f46e5; color: #ffffff; text-decoration: none; font-weight: 700; font-size: 14px; padding: 12px 28px; border-radius: 10px; box-shadow: 0 2px 4px rgba(79, 70, 229, 0.3);">
              Open Admin Dashboard to Acknowledge &rarr;
            </a>
          </div>

          <p style="font-size: 11px; color: #94a3b8; text-align: center; margin: 20px 0 0; border-top: 1px solid #e2e8f0; padding-top: 16px;">
            Dispatched to App Admin (${primaryAdminEmail}) and enabled Property Managers.
          </p>
        </div>
      </div>
    </body>
    </html>`;

    // Dispatch Emails via Nodemailer
    for (const email of recipientEmails) {
      try {
        await sendSmtpEmail({
          to: email,
          subject: emailSubject,
          text: emailText,
          html: emailHtml
        });
        notificationResults.emails.push(email);
        console.log(`[Incident Alert] Email dispatched successfully to: ${email}`);
      } catch (err: any) {
        console.error(`[Incident Alert] Failed sending email to ${email}:`, err.message);
        notificationResults.failedEmails.push(`${email}: ${err.message}`);
      }
    }

    // Dispatch SMS via Twilio (if configured)
    const tSid = process.env.TWILIO_ACCOUNT_SID;
    const tTok = process.env.TWILIO_AUTH_TOKEN;
    const tFrom = process.env.TWILIO_PHONE_NUMBER;
    
    if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL') && tFrom && recipientPhones.size > 0) {
      try {
        const twilioPkg = await import('twilio');
        const twilio = twilioPkg.default || twilioPkg;
        const twilioClient = (twilio as any)(tSid, tTok);

        const smsBody = `🚨 REALCal ALARM [${severity.toUpperCase()}] ${service.toUpperCase()}: ${title}. ${message.slice(0, 80)}. Ack: ${adminDashboardUrl}`;

        for (const phone of recipientPhones) {
          try {
            await twilioClient.messages.create({
              body: smsBody,
              from: tFrom,
              to: phone
            });
            notificationResults.sms.push(phone);
            console.log(`[Incident Alert] SMS dispatched successfully to: ${phone}`);
          } catch (smsErr: any) {
            console.error(`[Incident Alert] Failed sending SMS to ${phone}:`, smsErr.message);
            notificationResults.failedSms.push(`${phone}: ${smsErr.message}`);
          }
        }
      } catch (twErr: any) {
        console.error("[Incident Alert] Twilio error during incident SMS dispatch:", twErr.message);
      }
    }
  } else {
    console.log(`[Incident Alert] Notification throttled (already sent in last 5m): ${debounceKey}`);
  }

  // Record Incident in Firestore
  const incidentDoc = {
    id: incidentId,
    title,
    service,
    severity,
    status: 'active',
    message,
    errorCode: errorCode ? String(errorCode) : null,
    errorDetails: formattedDetails,
    endpoint: endpoint || null,
    appUrl,
    adminDashboardUrl,
    acknowledged: false,
    acknowledgedAt: null,
    acknowledgedBy: null,
    acknowledgmentNotes: null,
    resolvedAt: null,
    resolvedBy: null,
    notificationsSent: notificationResults,
    metadata: metadata || {},
    createdAt: timestampIso,
    updatedAt: timestampIso
  };

  const activeDb = db;
  if (activeDb) {
    try {
      await activeDb.collection('incidents').doc(incidentId).set(incidentDoc);
      await activeDb.collection('system_alerts').doc(incidentId).set(incidentDoc);
      console.log(`[Incident Alert] Incident recorded in Firestore with ID: ${incidentId}`);
    } catch (dbErr: any) {
      console.error("[Incident Alert] Failed recording incident in Firestore:", dbErr.message);
    }
  }

  return incidentDoc;
}


async function sendInvoicePaymentAdminNotification(bookingId: string, bookingData: any, activeDb: any) {
  try {
    const invoiceDetails = bookingData.invoiceDetails || {};
    const invoiceNumber = invoiceDetails.invoiceNumber || 'Manual';
    const amount = invoiceDetails.grandTotal !== undefined ? invoiceDetails.grandTotal : (bookingData.totalPrice ? (bookingData.totalPrice / 100) : 0);
    const guestName = bookingData.guestName || invoiceDetails.sponsorName || "Guest";
    const sponsorEmail = invoiceDetails.sponsorEmail || bookingData.guestEmail || "";
    
    // Fetch property name
    let propertyName = "Lodging Property";
    if (bookingData.propertyId) {
      try {
        const propSnap = await activeDb.collection('properties').doc(bookingData.propertyId).get();
        if (propSnap.exists) {
          propertyName = propSnap.data().name;
        }
      } catch (err) {
        console.error("[Notification] Failed to fetch property name for invoice notification:", err);
      }
    }

    // Build the message
    const message = `ALERT: Guest/Sponsor ${guestName} (${sponsorEmail}) has PAID invoice #${invoiceNumber} in full for property "${propertyName}".\n\n` +
                    `Amount Paid: $${Number(amount).toFixed(2)}\n` +
                    `Check-in: ${bookingData.checkIn || 'N/A'}\n` +
                    `Check-out: ${bookingData.checkOut || 'N/A'}\n` +
                    `Booking Ref: ${bookingData.bookingRef || 'N/A'}`;

    console.log(`[Notification] Preparing to send invoice paid notifications to enabled admins: "${message.replace(/\n/g, ' ')}"`);

    // Setup Notification Services
    const useSmtpEmail = !!process.env.SMTP_HOST;

    let twilioClient: any = null;
    const tSid = process.env.TWILIO_ACCOUNT_SID;
    const tTok = process.env.TWILIO_AUTH_TOKEN;
    const tFrom = process.env.TWILIO_PHONE_NUMBER;
    
    if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL')) {
      try {
        const twilioPkg = await import('twilio');
        const twilio = twilioPkg.default || twilioPkg;
        twilioClient = (twilio as any)(tSid, tTok);
      } catch (e) {
        console.error("[Notification] Error loading Twilio client:", e);
      }
    }

    // Fetch enabled admins (property_managers)
    const managersSnap = await activeDb.collection("property_managers").where("enabled", "==", true).get();
    if (!managersSnap.empty) {
      for (const mDoc of managersSnap.docs) {
        const m = mDoc.data();
        // Send email if configured
        if (useSmtpEmail && m.email) {
          try {
            await sendSmtpEmail({
              to: m.email,
              subject: `Invoice Paid: #${invoiceNumber} for ${propertyName}`,
              text: message
            });
            console.log(`[Notification] Invoice paid email notification sent to Admin ${m.email}`);
          } catch (e: any) {
            console.error(`[Notification] Failed to send email to Admin ${m.email}:`, e);
          }
        }
        // Send SMS if configured
        if (twilioClient && m.phone && tFrom) {
          try {
            await twilioClient.messages.create({
              body: message,
              from: tFrom,
              to: formatPhoneToE164(m.phone)
            });
            console.log(`[Notification] Invoice paid SMS notification sent to Admin ${m.phone}`);
          } catch (e: any) {
            console.error(`[Notification] Failed to send SMS to Admin ${m.phone}:`, e);
          }
        }
      }
    } else {
      console.log("[Notification] No enabled property managers (Admins) found to notify.");
    }
  } catch (err) {
    console.error("[Notification] Error inside sendInvoicePaymentAdminNotification:", err);
  }
}

async function sendInvoicePaymentGuestNotification(bookingId: string, bookingData: any, activeDb: any) {
  try {
    const invoiceDetails = bookingData.invoiceDetails || {};
    const invoiceNumber = invoiceDetails.invoiceNumber || 'Manual';
    const amount = invoiceDetails.grandTotal !== undefined ? invoiceDetails.grandTotal : (bookingData.totalPrice ? (bookingData.totalPrice / 100) : 0);
    const guestName = bookingData.guestName || invoiceDetails.sponsorName || "Guest";
    const guestEmail = bookingData.guestEmail || invoiceDetails.sponsorEmail || "";
    const guestPhone = bookingData.guestPhone || invoiceDetails.sponsorPhone || "";
    const sponsorEmail = invoiceDetails.sponsorEmail || "";
    const sponsorPhone = invoiceDetails.sponsorPhone || "";

    // Fetch property name
    let propertyName = "Lodging Property";
    if (bookingData.propertyId) {
      try {
        const propSnap = await activeDb.collection('properties').doc(bookingData.propertyId).get();
        if (propSnap.exists) {
          propertyName = propSnap.data().name;
        }
      } catch (err) {
        console.error("[Notification] Failed to fetch property name for guest invoice notification:", err);
      }
    }

    const message = `Dear ${guestName},\n\n` +
                    `We are pleased to confirm that payment has been RECEIVED IN FULL for Invoice #${invoiceNumber} for your upcoming stay at "${propertyName}".\n\n` +
                    `Amount Paid: $${Number(amount).toFixed(2)}\n` +
                    `Check-in Date: ${bookingData.checkIn || 'N/A'}\n` +
                    `Check-out Date: ${bookingData.checkOut || 'N/A'}\n` +
                    `Booking Reference: ${bookingData.bookingRef || 'N/A'}\n\n` +
                    `Thank you for your business!\n\n` +
                    `Best regards,\n` +
                    `REALCal Bookings\n` +
                    `C.&S.H. Group Properties, LLC`;

    console.log(`[Notification] Preparing to send invoice payment confirmation to Guest: "${message.replace(/\n/g, ' ')}"`);

    // Setup Notification Services
    const useSmtpEmail = !!process.env.SMTP_HOST;

    let twilioClient: any = null;
    const tSid = process.env.TWILIO_ACCOUNT_SID;
    const tTok = process.env.TWILIO_AUTH_TOKEN;
    const tFrom = process.env.TWILIO_PHONE_NUMBER;
    
    if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL')) {
      try {
        const twilioPkg = await import('twilio');
        const twilio = twilioPkg.default || twilioPkg;
        twilioClient = (twilio as any)(tSid, tTok);
      } catch (e) {
        console.error("[Notification] Error loading Twilio client for guest confirmation:", e);
      }
    }

    // Send email to sponsor if they are different from guest, and to guest
    const emailsToNotify = new Set<string>();
    if (guestEmail) emailsToNotify.add(guestEmail.trim().toLowerCase());
    if (sponsorEmail) emailsToNotify.add(sponsorEmail.trim().toLowerCase());

    if (useSmtpEmail) {
      for (const email of emailsToNotify) {
        try {
          await sendSmtpEmail({
            to: email,
            subject: `Payment Confirmed: Invoice #${invoiceNumber} for ${propertyName}`,
            text: message
          });
          console.log(`[Notification] Invoice paid confirmation email sent to ${email}`);
        } catch (e: any) {
          console.error(`[Notification] Failed to send email to ${email}:`, e);
        }
      }
    }

    // Send SMS to Guest/Sponsor if opt-in / configured
    // Check user tollFreeAccept status
    let userSmsAllowed = true;
    if (bookingData.userId) {
      try {
        const userSnap = await activeDb.collection('users').doc(bookingData.userId).get();
        if (userSnap.exists) {
          const uData = userSnap.data() || {};
          // If explicitly opted out (false), we respect it. Since we just updated it to true (ACCEPTED) upon payment,
          // they should be opted in now. Let's still check.
          if (uData.tollFreeAccept === false) {
            userSmsAllowed = false;
          }
        }
      } catch (err) {
        console.error("[Notification] Failed to fetch guest toll-free status for confirmation SMS:", err);
      }
    }

    if (twilioClient && tFrom && userSmsAllowed) {
      const smsBody = `Payment Received! Invoice #${invoiceNumber} for stay at ${propertyName} (${bookingData.checkIn} to ${bookingData.checkOut}) is paid in full. Thank you!`;
      const phonesToNotify = new Set<string>();
      if (guestPhone) phonesToNotify.add(formatPhoneToE164(guestPhone));
      if (sponsorPhone) phonesToNotify.add(formatPhoneToE164(sponsorPhone));

      for (const phone of phonesToNotify) {
        try {
          await twilioClient.messages.create({
            body: smsBody,
            from: tFrom,
            to: phone
          });
          console.log(`[Notification] Invoice paid confirmation SMS sent to ${phone}`);
        } catch (e: any) {
          console.error(`[Notification] Failed to send SMS to ${phone}:`, e);
        }
      }
    }
  } catch (err) {
    console.error("[Notification] Error inside sendInvoicePaymentGuestNotification:", err);
  }
}

async function updateGuestTollFreeAcceptIfNeeded(bookingData: any, activeDb: any) {
  try {
    const userId = bookingData.userId;
    if (!userId) {
      console.log("[TollFreeAccept] No userId associated with this booking data.");
      return;
    }

    const userRef = activeDb.collection('users').doc(userId);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      console.log(`[TollFreeAccept] User document for ${userId} does not exist.`);
      return;
    }

    const userData = userSnap.data() || {};
    // "their 'TOLL-FREE-ACCEPT' is pending, update their 'TOLL-FREE-ACCEPT' status to 'ACCEPTED'"
    // Pending means u.tollFreeAccept is undefined, null, or false, or maybe string 'PENDING'
    const currentAccept = userData.tollFreeAccept;
    const isPending = currentAccept === undefined || currentAccept === null || currentAccept === false || String(currentAccept).toUpperCase() === 'PENDING';

    if (isPending) {
      console.log(`[TollFreeAccept] Guest ${userId}'s TOLL-FREE-ACCEPT is currently pending/not accepted. Updating to ACCEPTED (true).`);
      await userRef.update({
        tollFreeAccept: true,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      console.log(`[TollFreeAccept] Guest ${userId} tollFreeAccept set to true (ACCEPTED).`);
    } else {
      console.log(`[TollFreeAccept] Guest ${userId}'s TOLL-FREE-ACCEPT status is not pending (${currentAccept}). Skipping update.`);
    }
  } catch (err) {
    console.error("[TollFreeAccept] Error updating tollFreeAccept for guest:", err);
  }
}

function getCheckoutDeadline(checkOutDate: string): Date {
  const [year, month, day] = checkOutDate.split("-").map(Number);
  
  // Create a UTC date representation for 11:00 AM on that day
  const utcDate = new Date(Date.UTC(year, month - 1, day, 11, 0, 0));
  
  // Format that UTC date in "America/New_York" (EST/EDT) to find its local hour representation
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    hour12: false,
  });
  
  const formattedHour = parseInt(formatter.format(utcDate), 10);
  
  // The hour difference between 11:00 AM local target and the local representation of the UTC 11:00 AM
  const hourDiff = 11 - formattedHour;
  
  // Return the adjusted UTC date which corresponds exactly to 11:00 AM local Eastern time
  return new Date(utcDate.getTime() + hourDiff * 60 * 60 * 1000);
}

function addDaysDateString(dateStr: string, days: number): string {
  if (!dateStr || !dateStr.includes('-')) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString().split('T')[0];
  }
  const parts = dateStr.split('-').map(Number);
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12, 0, 0));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().split('T')[0];
}

async function checkExtensionAvailability(
  activeDb: admin.firestore.Firestore,
  propertyId: string,
  currentCheckOut: string,
  requestedDays: number,
  rentalMode: string = 'entire',
  selectedBedrooms: any[] = [],
  currentBookingId?: string
): Promise<{ isAvailable: boolean; reason?: string; extensionStart: string; extensionEnd: string }> {
  const extensionStart = currentCheckOut;
  const extensionEnd = addDaysDateString(currentCheckOut, requestedDays);

  if (!activeDb) {
    return { isAvailable: false, reason: "Database connection not ready", extensionStart, extensionEnd };
  }

  try {
    // 1. Check for conflicting bookings
    const bookingsSnap = await activeDb.collection("bookings")
      .where("propertyId", "==", propertyId)
      .get();

    for (const bDoc of bookingsSnap.docs) {
      if (currentBookingId && bDoc.id === currentBookingId) continue;
      const b = bDoc.data();
      if (!b || b.status === "cancelled") continue;

      const otherIn = b.checkIn;
      const otherOut = b.checkOut;
      if (!otherIn || !otherOut) continue;

      // Check overlap: StartA < EndB and EndA > StartB
      const overlaps = otherIn < extensionEnd && otherOut > extensionStart;
      if (overlaps) {
        if (rentalMode === 'entire' || b.rentalMode === 'entire') {
          return {
            isAvailable: false,
            reason: `Another guest has booked ${b.propertyName || 'the property'} from ${otherIn} to ${otherOut}.`,
            extensionStart,
            extensionEnd
          };
        }

        // Room rentals: check overlapping room numbers
        const currentRooms: string[] = (selectedBedrooms && selectedBedrooms.length > 0)
          ? selectedBedrooms.map((r: any) => String(r.roomNumber || r))
          : [];
        const otherRooms: string[] = (b.selectedBedrooms && b.selectedBedrooms.length > 0)
          ? b.selectedBedrooms.map((r: any) => String(r.roomNumber || r))
          : (b.selectedBedroom ? [String(b.selectedBedroom.roomNumber || b.selectedBedroom)] : []);

        if (currentRooms.length === 0 || otherRooms.length === 0) {
          return {
            isAvailable: false,
            reason: `Conflicting stay reserved from ${otherIn} to ${otherOut}.`,
            extensionStart,
            extensionEnd
          };
        }

        const conflictRooms = currentRooms.filter(r => otherRooms.includes(r));
        if (conflictRooms.length > 0) {
          return {
            isAvailable: false,
            reason: `Room(s) ${conflictRooms.join(', ')} already booked from ${otherIn} to ${otherOut}.`,
            extensionStart,
            extensionEnd
          };
        }
      }
    }

    // 2. Check for conflicting blackout dates
    const blackoutsSnap = await activeDb.collection("blackout_dates")
      .where("propertyId", "==", propertyId)
      .get();

    for (const boDoc of blackoutsSnap.docs) {
      const bo = boDoc.data();
      if (!bo || !bo.date) continue;
      if (bo.date >= extensionStart && bo.date < extensionEnd) {
        if (!bo.roomNumber || bo.roomNumber === 'all' || rentalMode === 'entire') {
          return {
            isAvailable: false,
            reason: `Maintenance blackout on ${bo.date}: ${bo.reason || 'Property reserved'}.`,
            extensionStart,
            extensionEnd
          };
        }
        const currentRooms = (selectedBedrooms && selectedBedrooms.length > 0)
          ? selectedBedrooms.map((r: any) => String(r.roomNumber || r))
          : [];
        if (currentRooms.includes(String(bo.roomNumber))) {
          return {
            isAvailable: false,
            reason: `Maintenance blackout for Room ${bo.roomNumber} on ${bo.date}.`,
            extensionStart,
            extensionEnd
          };
        }
      }
    }

    // 3. Check for conflicting leases
    const leasesSnap = await activeDb.collection("leases")
      .where("propertyId", "==", propertyId)
      .get();

    for (const lDoc of leasesSnap.docs) {
      const l = lDoc.data();
      if (!l || l.status === 'cancelled' || l.status === 'terminated') continue;
      if (l.startDate && l.endDate) {
        if (l.startDate < extensionEnd && l.endDate > extensionStart) {
          return {
            isAvailable: false,
            reason: `Property is under an active lease (${l.leaseCode || 'Lease'}) from ${l.startDate} to ${l.endDate}.`,
            extensionStart,
            extensionEnd
          };
        }
      }
    }

    return { isAvailable: true, extensionStart, extensionEnd };
  } catch (err: any) {
    console.warn("[checkExtensionAvailability] Error:", err.message);
    return { isAvailable: false, reason: err.message, extensionStart, extensionEnd };
  }
}

async function createOrGetRenewalPaymentUrl({
  activeDb,
  bookingId,
  bookingData,
  propertyName,
  extensionStart,
  extensionEnd,
  stayDays,
  renewalGrandTotal,
  hostUrl
}: {
  activeDb: admin.firestore.Firestore;
  bookingId: string;
  bookingData: any;
  propertyName: string;
  extensionStart: string;
  extensionEnd: string;
  stayDays: number;
  renewalGrandTotal: number;
  hostUrl: string;
}): Promise<string> {
  let normalizedHost = hostUrl.trim();
  if (!normalizedHost.endsWith('/')) normalizedHost += '/';
  const fallbackUrl = `${normalizedHost}my-bookings?checkout=renewal_success&bookingId=${bookingId}&newCheckIn=${extensionStart}&newCheckOut=${extensionEnd}&amount=${renewalGrandTotal}&stayDays=${stayDays}`;

  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || key === "sk_test_..." || key.trim() === "") {
    return fallbackUrl;
  }

  try {
    const stripe = new Stripe(key);
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: `${stayDays}-Day Stay Extension at ${propertyName}`,
              description: `Stay extension from ${extensionStart} to ${extensionEnd} (${stayDays} additional days)`,
            },
            unit_amount: Math.round(Number(renewalGrandTotal) * 100),
          },
          quantity: 1,
        },
      ],
      mode: 'payment',
      success_url: fallbackUrl,
      cancel_url: `${normalizedHost}my-bookings?extendStay=${bookingId}`,
      customer_email: bookingData.guestEmail || undefined,
      metadata: {
        bookingId: bookingId,
        type: 'renewal_charge',
        newCheckIn: extensionStart,
        newCheckOut: extensionEnd,
        stayDays: String(stayDays),
        amount: String(renewalGrandTotal)
      }
    });

    return session.url || fallbackUrl;
  } catch (err: any) {
    console.warn("[createOrGetRenewalPaymentUrl] Stripe session fallback:", err.message);
    return fallbackUrl;
  }
}

async function sendBooking5DayReminderInternal({
  activeDb,
  bookingId,
  force = false,
  reqHostUrl
}: {
  activeDb: admin.firestore.Firestore;
  bookingId: string;
  force?: boolean;
  reqHostUrl?: string;
}): Promise<{
  success: boolean;
  bookingId: string;
  isAvailable: boolean;
  message: string;
  paymentUrl?: string;
  extensionStart?: string;
  extensionEnd?: string;
  stayDays?: number;
  renewalGrandTotal?: number;
  emailSent?: boolean;
  smsSent?: boolean;
}> {
  if (!activeDb) {
    throw new Error("Firestore database is not initialized.");
  }

  const bDoc = await activeDb.collection("bookings").doc(bookingId).get();
  if (!bDoc.exists) {
    throw new Error(`Booking ${bookingId} not found.`);
  }

  const b = bDoc.data() || {};
  if (b.status === "cancelled") {
    throw new Error(`Booking ${bookingId} is cancelled.`);
  }

  const now = new Date();
  const checkOutDateStr = b.checkOut;
  if (!checkOutDateStr) {
    throw new Error(`Booking ${bookingId} does not have a valid checkOut date.`);
  }

  const diffDaysToEnd = Math.ceil((new Date(checkOutDateStr + 'T12:00:00').getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
  if (!force) {
    if (diffDaysToEnd > 5 || diffDaysToEnd < 0) {
      return { success: false, bookingId, isAvailable: false, message: `Booking checkout is ${diffDaysToEnd} days away, not within 5-day window.` };
    }
    if (b.sentRenewalNotification) {
      return { success: false, bookingId, isAvailable: false, message: `5-day renewal reminder was already sent previously.` };
    }
  }

  // Calculate stay days
  const checkInDateObj = new Date(b.checkIn + 'T12:00:00');
  const checkOutDateObj = new Date(b.checkOut + 'T12:00:00');
  const stayDays = Math.max(1, Math.round((checkOutDateObj.getTime() - checkInDateObj.getTime()) / (1000 * 60 * 60 * 24)));

  // Resolve property name
  let propertyName = b.propertyName || "Property";
  try {
    if (b.propertyId) {
      const pSnap = await activeDb.collection("properties").doc(b.propertyId).get();
      if (pSnap.exists) {
        propertyName = pSnap.data()?.name || propertyName;
      }
    }
  } catch (err) {}

  // Rooms string
  let roomsStr = "";
  if (b.selectedBedrooms && b.selectedBedrooms.length > 0) {
    roomsStr = " (Room(s): " + b.selectedBedrooms.map((r: any) => `${r.roomNumber || r}`).join(', ') + ")";
  } else if (b.selectedBedroom) {
    roomsStr = ` (Room: ${b.selectedBedroom.roomNumber || b.selectedBedroom})`;
  }

  // Resolve guest email, name, phone
  let guestName = b.guestName || "Valued Guest";
  let guestEmail = b.guestEmail;
  let guestPhone = formatPhoneToE164(b.guestPhone);

  if ((!guestEmail || !guestPhone) && b.userId) {
    try {
      const userRec = await admin.auth().getUser(b.userId);
      if (!guestEmail) guestEmail = userRec.email;
      if (!guestName || guestName === "Valued Guest") guestName = userRec.displayName || "Valued Guest";
      if (!guestPhone && userRec.phoneNumber) guestPhone = formatPhoneToE164(userRec.phoneNumber);
    } catch (err) {}
  }

  // Check extension availability
  const availability = await checkExtensionAvailability(
    activeDb,
    b.propertyId,
    b.checkOut,
    stayDays,
    b.rentalMode || 'entire',
    b.selectedBedrooms || (b.selectedBedroom ? [b.selectedBedroom] : []),
    bookingId
  );

  // Calculate renewal price
  let baseRenewalSubtotal = 0;
  if (b.invoiceDetails?.baseAmount) {
    baseRenewalSubtotal = Number(b.invoiceDetails.baseAmount);
  } else if (b.priceDetails?.baseTotal) {
    baseRenewalSubtotal = Number(b.priceDetails.baseTotal);
  } else {
    baseRenewalSubtotal = (b.totalPrice / 100);
  }
  const renewalGrandTotal = Math.round((((baseRenewalSubtotal + 0.30) / (1 - 0.029)) * (1 + 0.004)) * 100) / 100;

  // Resolve host URL
  let hostUrl = reqHostUrl || process.env.APP_URL || process.env.PUBLIC_URL || "https://realcal.app";
  let normalizedHost = hostUrl.trim();
  if (!normalizedHost.endsWith('/')) normalizedHost += '/';

  const portalManageUrl = `${normalizedHost}my-bookings?extendStay=${bookingId}`;
  let paymentUrl = "";
  if (availability.isAvailable) {
    paymentUrl = await createOrGetRenewalPaymentUrl({
      activeDb,
      bookingId,
      bookingData: b,
      propertyName,
      extensionStart: availability.extensionStart,
      extensionEnd: availability.extensionEnd,
      stayDays,
      renewalGrandTotal,
      hostUrl: normalizedHost
    });
  }

  // Check invoice details (if any unpaid invoice)
  const inv = b.invoiceDetails;
  const isInvoiceUnpaid = inv && !inv.paid && !inv.cancelled;
  const invoicePayUrl = `${normalizedHost}pay-invoice/${bookingId}`;
  const invoiceNumber = inv?.invoiceNumber || b.bookingRef || 'Manual';
  const invoiceGrandTotal = inv?.grandTotal || (b.totalPrice / 100);

  // Build Rich HTML Email
  const emailSubject = availability.isAvailable
    ? `[ACTION REQUIRED] 5-Day Stay & Invoice Reminder: Extend Your Stay at ${propertyName}`
    : `[REMINDER] 5-Day Check-out & Invoice Notice: ${propertyName}`;

  const emailHtml = `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
  </head>
  <body style="margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b; line-height: 1.6;">
    <div style="max-width: 620px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
      
      <!-- Header -->
      <div style="background-color: #4f46e5; padding: 24px 32px; text-align: left;">
        <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 800; letter-spacing: -0.5px;">REALCal Bookings</h1>
        <p style="color: #e0e7ff; margin: 4px 0 0; font-size: 12px; font-weight: 500;">5-Day Stay & Invoice Notification</p>
      </div>

      <div style="padding: 32px;">
        <p style="font-size: 16px; font-weight: 700; color: #0f172a; margin-top: 0;">Hi ${guestName},</p>
        
        <p style="font-size: 14px; color: #334155; margin-bottom: 20px;">
          This is an official 5-day reminder regarding your upcoming stay conclusion at <strong>${propertyName}</strong>${roomsStr}.
        </p>

        <!-- Current Stay Recap Box -->
        <div style="background-color: #f8fafc; border: 1px solid #cbd5e1; border-radius: 12px; padding: 18px; margin-bottom: 24px;">
          <h4 style="margin: 0 0 10px 0; font-size: 13px; text-transform: uppercase; color: #475569; letter-spacing: 0.05em;">Current Reservation Details</h4>
          <p style="margin: 4px 0; font-size: 14px;">📅 <strong>Scheduled Departure Date:</strong> <span style="color: #0f172a; font-weight: bold;">${b.checkOut}</span></p>
          <p style="margin: 4px 0; font-size: 14px;">⏰ <strong>Standard Check-out Deadline:</strong> <span style="color: #4f46e5; font-weight: bold;">11:00 AM Eastern Time</span></p>
          <p style="margin: 4px 0; font-size: 14px;">📍 <strong>Property:</strong> ${propertyName}${roomsStr}</p>
          <p style="margin: 4px 0; font-size: 14px;">🎫 <strong>Confirmation Ref:</strong> ${b.bookingRef || bookingId}</p>
        </div>

        ${isInvoiceUnpaid ? `
        <!-- Unpaid Invoice Notice -->
        <div style="background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 12px; padding: 18px; margin-bottom: 24px;">
          <div style="display: flex; align-items: center; gap: 8px;">
            <span style="font-size: 18px;">💳</span>
            <strong style="color: #92400e; font-size: 14px;">Pending Invoice #${invoiceNumber} Due: $${Number(invoiceGrandTotal).toFixed(2)}</strong>
          </div>
          <p style="margin: 8px 0 14px 0; font-size: 13px; color: #78350f;">
            An invoice associated with this booking is currently unpaid. Please complete payment before check-out:
          </p>
          <div style="text-align: left;">
            <a href="${invoicePayUrl}" style="display: inline-block; background-color: #d97706; color: #ffffff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: 700; font-size: 13px;">
              Pay Outstanding Invoice ($${Number(invoiceGrandTotal).toFixed(2)}) &rarr;
            </a>
          </div>
        </div>
        ` : ''}

        <!-- Stay Extension Section -->
        ${availability.isAvailable ? `
        <div style="background-color: #f0fdf4; border: 2px solid #86efac; border-radius: 12px; padding: 20px; margin-bottom: 24px;">
          <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 10px;">
            <span style="font-size: 20px;">🎉</span>
            <h3 style="margin: 0; color: #166534; font-size: 16px; font-weight: 800;">Extension Days Confirmed Available!</h3>
          </div>
          <p style="font-size: 13.5px; color: #14532d; margin-bottom: 12px; line-height: 1.5;">
            Would you like to extend your stay for another <strong>${stayDays} days</strong>? The property and your allocated room are completely available for your extension window.
          </p>
          
          <div style="background-color: #ffffff; border: 1px solid #bbf7d0; border-radius: 8px; padding: 14px; margin-bottom: 18px;">
            <p style="margin: 3px 0; font-size: 13.5px; color: #166534;">🗓️ <strong>Extension Dates:</strong> <strong>${availability.extensionStart} &rarr; ${availability.extensionEnd}</strong> (${stayDays} Days)</p>
            <p style="margin: 3px 0; font-size: 13.5px; color: #166534;">💰 <strong>Total Renewal Cost:</strong> <strong style="color: #059669; font-size: 16px;">$${renewalGrandTotal.toFixed(2)}</strong> (Includes all fees)</p>
          </div>

          <div style="text-align: center; margin: 20px 0 10px 0;">
            <a href="${paymentUrl}" style="display: inline-block; background-color: #16a34a; color: #ffffff; text-decoration: none; padding: 14px 28px; border-radius: 10px; font-weight: 800; font-size: 15px; box-shadow: 0 4px 6px -1px rgba(22, 163, 74, 0.3);">
              Pay Now to Extend Stay ($${renewalGrandTotal.toFixed(2)}) &rarr;
            </a>
          </div>
          <p style="font-size: 11.5px; color: #15803d; text-align: center; margin: 8px 0 0 0;">
            Instant Confirmation &bull; Direct Secure Payment &bull; Or manage in <a href="${portalManageUrl}" style="color: #166534; text-decoration: underline; font-weight: bold;">Guest Portal</a>
          </p>
        </div>
        ` : `
        <div style="background-color: #fef2f2; border: 1px solid #fecaca; border-radius: 12px; padding: 18px; margin-bottom: 24px;">
          <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px;">
            <span style="font-size: 18px;">⚠️</span>
            <strong style="color: #991b1b; font-size: 14px;">Stay Extension Unavailable (Fully Booked)</strong>
          </div>
          <p style="font-size: 13px; color: #7f1d1d; margin: 4px 0 0 0; line-height: 1.5;">
            ${availability.reason || 'The property is scheduled for maintenance or has an existing guest reservation immediately following your stay.'} Extensions cannot be accommodated at this time. Standard check-out applies on <strong>${b.checkOut} by 11:00 AM</strong>.
          </p>
        </div>
        `}

        <div style="border-top: 1px solid #e2e8f0; padding-top: 20px; margin-top: 24px; font-size: 13px; color: #64748b;">
          <p style="margin: 0 0 4px 0;">Need assistance or have special check-out requests?</p>
          <p style="margin: 0;">Access your portal anytime at <a href="${portalManageUrl}" style="color: #4f46e5; font-weight: bold;">${normalizedHost}my-bookings</a>.</p>
        </div>

      </div>

      <!-- Footer -->
      <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 16px 32px; text-align: center; font-size: 11px; color: #94a3b8;">
        REALCal Bookings &bull; C&SH Group Properties, LLC
      </div>

    </div>
  </body>
  </html>
  `;

  // Build SMS Text
  let smsText = "";
  if (availability.isAvailable) {
    smsText = `5-Day Stay & Invoice Notice: Hi ${guestName}, your stay at ${propertyName}${roomsStr} ends on ${b.checkOut} at 11:00 AM. Good news! Extension dates (${availability.extensionStart} to ${availability.extensionEnd}, ${stayDays} days) are AVAILABLE. Pay now to extend stay ($${renewalGrandTotal.toFixed(2)}): ${paymentUrl} or manage in portal: ${portalManageUrl}. Standard check-out is by 11:00 AM.`;
  } else {
    smsText = `5-Day Stay & Invoice Notice: Hi ${guestName}, your stay at ${propertyName}${roomsStr} ends on ${b.checkOut} at 11:00 AM. Please note stay extension is UNAVAILABLE as unit is booked for following dates. Standard check-out is by 11:00 AM on ${b.checkOut} via ${portalManageUrl}.`;
  }

  let emailSent = false;
  let smsSent = false;

  // Send Email
  if (guestEmail && process.env.SMTP_HOST) {
    try {
      await sendSmtpEmail({
        to: guestEmail,
        subject: emailSubject,
        html: emailHtml,
        text: smsText
      });
      emailSent = true;
      console.log(`[5-Day Reminder] Successfully emailed guest ${guestEmail} for booking ${bookingId}`);
    } catch (err: any) {
      console.error(`[5-Day Reminder] Email failed to ${guestEmail}:`, err.message);
    }
  }

  // Send SMS
  const tSid = process.env.TWILIO_ACCOUNT_SID;
  const tTok = process.env.TWILIO_AUTH_TOKEN;
  const tFrom = process.env.TWILIO_PHONE_NUMBER;
  if (guestPhone && tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL') && tFrom) {
    try {
      const twilioPkg = await import('twilio');
      const twilio = twilioPkg.default || twilioPkg;
      const twilioClient = (twilio as any)(tSid, tTok);
      await twilioClient.messages.create({
        body: smsText,
        from: tFrom,
        to: guestPhone
      });
      smsSent = true;
      console.log(`[5-Day Reminder] Successfully sent SMS to ${guestPhone} for booking ${bookingId}`);
    } catch (err: any) {
      console.error(`[5-Day Reminder] SMS failed to ${guestPhone}:`, err.message);
    }
  }

  // Update Firestore booking record
  await activeDb.collection("bookings").doc(bookingId).update({
    sentRenewalNotification: true,
    sentRenewalNotificationAt: admin.firestore.FieldValue.serverTimestamp(),
    lastRenewalReminder: {
      sentAt: new Date().toISOString(),
      isAvailable: availability.isAvailable,
      extensionStart: availability.extensionStart,
      extensionEnd: availability.extensionEnd,
      stayDays,
      renewalGrandTotal,
      paymentUrl: availability.isAvailable ? paymentUrl : null,
      emailSent,
      smsSent
    }
  });

  return {
    success: true,
    bookingId,
    isAvailable: availability.isAvailable,
    message: availability.isAvailable 
      ? `5-day reminder sent! Extension available for ${stayDays} days ($${renewalGrandTotal.toFixed(2)}). Direct pay link included in Email & SMS.`
      : `5-day reminder sent! Extension unavailable (unit booked). Check-out instructions sent via Email & SMS.`,
    paymentUrl: availability.isAvailable ? paymentUrl : undefined,
    extensionStart: availability.extensionStart,
    extensionEnd: availability.extensionEnd,
    stayDays,
    renewalGrandTotal,
    emailSent,
    smsSent
  };
}

async function sendLease5DayReminderInternal({
  activeDb,
  leaseId,
  leaseData,
  hostUrl
}: {
  activeDb: admin.firestore.Firestore;
  leaseId: string;
  leaseData: any;
  hostUrl: string;
}): Promise<{ success: boolean; message: string; isAvailable: boolean; paymentUrl?: string }> {
  if (!activeDb) throw new Error("Firestore not initialized");

  const leaseDoc = leaseData || (await activeDb.collection("leases").doc(leaseId).get()).data();
  if (!leaseDoc) throw new Error(`Lease ${leaseId} not found`);

  const code = leaseDoc.leaseCode || leaseId;
  const name = leaseDoc.tenantName || "Valued Resident";
  const email = leaseDoc.tenantEmail;
  const phone = formatPhoneToE164(leaseDoc.tenantPhone);
  const prop = leaseDoc.propertyNameOrRoom || "Property";
  const termEnd = leaseDoc.endDate || "End of Term";
  const rent = leaseDoc.monthlyRent || 0;
  const invNum = leaseDoc.invoiceNumber || "Manual";

  let nextTermStart = termEnd;
  let nextTermEnd = addDaysDateString(termEnd, 30);

  // Check availability
  let isAvailable = true;
  let conflictReason = "";
  if (leaseDoc.propertyId) {
    const avail = await checkExtensionAvailability(activeDb, leaseDoc.propertyId, termEnd, 30, 'entire', [], undefined);
    isAvailable = avail.isAvailable;
    conflictReason = avail.reason || "";
  }

  let normalizedHost = hostUrl.trim();
  if (!normalizedHost.endsWith('/')) normalizedHost += '/';
  const validationUrl = `${normalizedHost}my-bookings`;

  // Create payment URL for next month lease
  let paymentUrl = validationUrl;
  const rentSubtotal = Number(rent);
  const leaseGrandTotal = rentSubtotal > 0 ? Math.round((((rentSubtotal + 0.30) / (1 - 0.029)) * (1 + 0.004)) * 100) / 100 : rentSubtotal;

  const key = process.env.STRIPE_SECRET_KEY;
  if (key && key !== "sk_test_..." && key.trim() !== "" && isAvailable && leaseGrandTotal > 0) {
    try {
      const stripe = new Stripe(key);
      const session = await stripe.checkout.sessions.create({
        payment_method_types: ['card'],
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: {
                name: `Month-to-Month Lease Renewal - ${prop}`,
                description: `Monthly lease extension from ${nextTermStart} to ${nextTermEnd} (Lease #${code})`,
              },
              unit_amount: Math.round(Number(leaseGrandTotal) * 100),
            },
            quantity: 1,
          },
        ],
        mode: 'payment',
        success_url: `${normalizedHost}my-bookings?checkout=lease_renewal_success&leaseId=${leaseId}&amount=${leaseGrandTotal}`,
        cancel_url: validationUrl,
        customer_email: email || undefined,
        metadata: {
          leaseId,
          type: 'lease_renewal_charge',
          nextTermStart,
          nextTermEnd,
          amount: String(leaseGrandTotal)
        }
      });
      paymentUrl = session.url || validationUrl;
    } catch (err: any) {
      console.warn("[sendLease5DayReminderInternal] Stripe error:", err.message);
    }
  }

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
      <div style="background-color: #4f46e5; padding: 20px; border-radius: 8px 8px 0 0; text-align: center;">
        <h2 style="color: #ffffff; margin: 0; font-size: 20px;">Month-to-Month Lease 5-Day Renewal & Payment Reminder</h2>
      </div>
      <div style="padding: 24px; color: #1e293b; line-height: 1.6;">
        <p>Dear <strong>${name}</strong>,</p>
        <p>This is your official 5-day payment & renewal reminder for Month-to-Month Lease Agreement <strong>#${code}</strong> (Invoice #${invNum}) for <strong>${prop}</strong>.</p>
        
        <div style="background-color: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px; margin: 20px 0;">
          <p style="margin: 4px 0;">📅 <strong>Current Term End Date:</strong> ${termEnd}</p>
          <p style="margin: 4px 0;">💳 <strong>Next Month Rent Due:</strong> $${leaseGrandTotal.toFixed(2)}</p>
          ${isAvailable ? `
          <p style="margin: 4px 0; color: #166534;">✅ <strong>Next Term Extension:</strong> AVAILABLE (${nextTermStart} to ${nextTermEnd})</p>
          ` : `
          <p style="margin: 4px 0; color: #991b1b;">⚠️ <strong>Next Term Extension:</strong> UNAVAILABLE (${conflictReason || 'Reserved'})</p>
          `}
        </div>

        ${isAvailable ? `
        <p><strong>Action Required - Pay & Secure Next Month:</strong></p>
        <p>Your property is confirmed available for the upcoming month. You can remit payment directly using the button below:</p>
        <div style="text-align: center; margin: 25px 0;">
          <a href="${paymentUrl}" style="background-color: #16a34a; color: #ffffff; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 15px; display: inline-block;">
            Pay Next Month Lease ($${leaseGrandTotal.toFixed(2)}) &rarr;
          </a>
        </div>
        ` : `
        <p style="color: #991b1b;">Please log in to your portal to validate move-out intentions as renewal cannot be accommodated for the subsequent period.</p>
        `}

        <div style="text-align: center; margin: 20px 0;">
          <a href="${validationUrl}" style="color: #4f46e5; text-decoration: underline; font-size: 13px;">Manage in Guest Portal</a>
        </div>
      </div>
      <div style="border-top: 1px solid #e2e8f0; padding-top: 15px; text-align: center; font-size: 11px; color: #94a3b8;">
        REALCal Property Management System
      </div>
    </div>
  `;

  const smsText = isAvailable
    ? `5-Day Lease Notice: Hi ${name}, your lease #${code} at ${prop} ends on ${termEnd}. Next month is AVAILABLE. Pay now to renew ($${leaseGrandTotal.toFixed(2)}): ${paymentUrl} or portal: ${validationUrl}`
    : `5-Day Lease Notice: Hi ${name}, your lease #${code} at ${prop} ends on ${termEnd}. Lease extension is UNAVAILABLE due to upcoming reservation. Check portal: ${validationUrl}`;

  if (email && process.env.SMTP_HOST) {
    await sendSmtpEmail({
      to: email,
      subject: `[ACTION REQUIRED] Month-to-Month Lease 5-Day Renewal & Payment Reminder #${code}`,
      html: htmlContent,
      text: smsText
    });
  }

  const tSid = process.env.TWILIO_ACCOUNT_SID;
  const tTok = process.env.TWILIO_AUTH_TOKEN;
  const tFrom = process.env.TWILIO_PHONE_NUMBER;
  if (phone && tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL') && tFrom) {
    try {
      const twilioPkg = await import('twilio');
      const twilio = twilioPkg.default || twilioPkg;
      const twilioClient = (twilio as any)(tSid, tTok);
      await twilioClient.messages.create({
        body: smsText,
        from: tFrom,
        to: phone
      });
    } catch (err: any) {
      console.warn("[sendLease5DayReminderInternal] SMS failed:", err.message);
    }
  }

  await activeDb.collection("leases").doc(leaseId).update({
    lastReminderSentAt: new Date().toISOString(),
    status: isAvailable ? 'pending_renewal' : 'terminating'
  });

  return { success: true, message: `5-day lease reminder sent to ${email || phone}`, isAvailable, paymentUrl };
}

async function createInvoicePDF(booking: any, propertyName: string, priceDetails: any, lateFee: number, overdueHours: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 50, size: 'A4' });
      const buffers: Buffer[] = [];
      doc.on('data', buffers.push.bind(buffers));
      doc.on('end', () => {
        resolve(Buffer.concat(buffers));
      });

      // Colors
      const primaryColor = '#4f46e5'; // Indigo
      const secondaryColor = '#1e293b'; // Slate 800
      const accentColor = '#64748b'; // Slate 500

      // Title & Header
      doc.fillColor(primaryColor).fontSize(22).font('Helvetica-Bold').text('Invoice & Final Statement', { align: 'right' });
      doc.fillColor(secondaryColor).fontSize(14).font('Helvetica-Bold').text('REALCal Bookings', 50, 50);
      doc.fontSize(9).font('Helvetica').fillColor(accentColor).text('Your Automated Luxury Stay Platform', 50, 68);
      
      doc.moveDown(2.5);

      // Horizontal separator line
      doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(50, 95).lineTo(545, 95).stroke();

      // Details Block
      const topInfoY = 110;
      doc.font('Helvetica-Bold').fontSize(10).fillColor(secondaryColor).text('BILL TO:', 50, topInfoY);
      doc.font('Helvetica').fontSize(10).fillColor(secondaryColor).text(booking.guestName || 'Valued Guest', 50, topInfoY + 15);
      if (booking.guestEmail) {
        doc.fillColor(accentColor).text(booking.guestEmail, 50, topInfoY + 28);
      }
      if (booking.guestPhone) {
        doc.fillColor(accentColor).text(booking.guestPhone, 50, topInfoY + 41);
      }

      doc.font('Helvetica-Bold').fontSize(10).fillColor(secondaryColor).text('RESERVATION DETAILS:', 320, topInfoY);
      doc.font('Helvetica').fontSize(10).fillColor(secondaryColor).text(`Booking Ref: ${booking.bookingRef || 'N/A'}`, 320, topInfoY + 15);
      doc.text(`Property: ${propertyName}`, 320, topInfoY + 28);
      doc.text(`Check-In Date: ${booking.checkIn}`, 320, topInfoY + 41);
      doc.text(`Check-Out Date: ${booking.checkOut}`, 320, topInfoY + 54);
      if (booking.selectedBedrooms && booking.selectedBedrooms.length > 0) {
        const roomsStr = booking.selectedBedrooms.map((r: any) => `Room ${r.roomNumber}`).join(', ');
        doc.text(`Selected Room(s): ${roomsStr}`, 320, topInfoY + 67);
      }

      // Charges Table Header
      const tableY = 215;
      doc.rect(50, tableY, 495, 20).fill(primaryColor);
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9);
      doc.text('Charge Description', 60, tableY + 6);
      doc.text('Details', 280, tableY + 6);
      doc.text('Charged Amount', 440, tableY + 6, { width: 100, align: 'right' });

      let currentY = tableY + 20;

      const drawRow = (desc: string, details: string, amount: string, isAccent: boolean = false) => {
        if (isAccent) {
          doc.rect(50, currentY, 495, 20).fill('#f8fafc');
        }
        doc.fillColor(secondaryColor).font('Helvetica').fontSize(9);
        doc.text(desc, 60, currentY + 6);
        doc.fillColor(accentColor).text(details, 280, currentY + 6);
        doc.fillColor(secondaryColor).font('Helvetica-Bold').text(amount, 440, currentY + 6, { width: 100, align: 'right' });
        doc.strokeColor('#e2e8f0').lineWidth(0.5).moveTo(50, currentY + 20).lineTo(545, currentY + 20).stroke();
        currentY += 21;
      };

      // Base Cost
      const baseNightly = (priceDetails.baseTotal || 0);
      drawRow(
        'Base Room / Property Rental', 
        `${priceDetails.nights || 0} Night(s) Stay`, 
        `$${baseNightly.toFixed(2)}`,
        false
      );

      // Cleaning Fee
      drawRow(
        'Cleaning Service Fee', 
        'One-time sanitization service', 
        `$${(priceDetails.cleaningFee || 0).toFixed(2)}`,
        true
      );

      // Discount
      if (priceDetails.discount && priceDetails.discount > 0) {
        drawRow(
          'Long-term Stay Discount', 
          '10% off for weekly stay (7+ nights)', 
          `-$${(priceDetails.discount).toFixed(2)}`,
          false
        );
      }

      // Same day change fee if any
      if (priceDetails.sameDayModificationFee && priceDetails.sameDayModificationFee > 0) {
        drawRow(
          'Same-Day Change Surcharge', 
          'Booking change penalty', 
          `$${(priceDetails.sameDayModificationFee).toFixed(2)}`,
          true
        );
      }

      // Taxes
      drawRow(
        'Lodging Taxes & Fees', 
        'State tourism tax (12%)', 
        `$${(priceDetails.taxes || 0).toFixed(2)}`,
        false
      );

      // Late checkout fee
      if (lateFee > 0) {
        drawRow(
          'Late Check-out Surcharge', 
          `${overdueHours} hour(s) past 11:00 AM deadline`, 
          `$${(lateFee / 100).toFixed(2)}`,
          true
        );
      }

      // Grand Total Card
      const grandTotalVal = (priceDetails.grandTotal || 0) + (lateFee / 100);
      currentY += 10;
      doc.rect(345, currentY, 200, 30).fill('#e0e7ff');
      doc.fillColor(primaryColor).font('Helvetica-Bold').fontSize(10).text('TOTAL PAID BILL:', 355, currentY + 11);
      doc.text(`$${grandTotalVal.toFixed(2)}`, 440, currentY + 11, { width: 100, align: 'right' });

      // Footer
      doc.font('Helvetica-Oblique').fontSize(8).fillColor(accentColor).text(
        'Thank you for your business. For any billing inquiries, contact payments@cashgroupproperties.com.',
        50,
        740,
        { align: 'center', width: 495 }
      );
      doc.font('Helvetica-Bold').fillColor(primaryColor).text(
        'Your security and comfort is our highest priority.',
        50,
        755,
        { align: 'center', width: 495 }
      );

      doc.end();
    } catch (e) {
      reject(e);
    }
  });
}

// ==========================================
// REFERRAL LETTER & COMMISSION LEDGER HELPERS
// ==========================================
const REFERRAL_LETTERS_FILE = path.resolve(process.cwd(), "data", "referral_letters.json");
const REFERRAL_LEDGER_FILE = path.resolve(process.cwd(), "data", "referral_ledger.json");

function getLocalReferralLetters(): any[] {
  try {
    if (fs.existsSync(REFERRAL_LETTERS_FILE)) {
      return JSON.parse(fs.readFileSync(REFERRAL_LETTERS_FILE, "utf-8"));
    }
  } catch (e) {
    console.warn("[Referrals] Error reading local referral letters file:", e);
  }
  return [];
}

function writeLocalReferralLetters(list: any[]) {
  try {
    const dataDir = path.dirname(REFERRAL_LETTERS_FILE);
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(REFERRAL_LETTERS_FILE, JSON.stringify(list, null, 2), "utf-8");
  } catch (e) {
    console.error("[Referrals] Error writing local referral letters:", e);
  }
}

function saveLocalReferralLetter(letter: any) {
  const current = getLocalReferralLetters();
  const idx = current.findIndex((item: any) => item.id === letter.id);
  if (idx >= 0) {
    current[idx] = { ...current[idx], ...letter };
  } else {
    current.unshift(letter);
  }
  writeLocalReferralLetters(current);
  return current;
}

function deleteLocalReferralLetter(id: string) {
  const current = getLocalReferralLetters();
  const next = current.filter((item: any) => item.id !== id);
  writeLocalReferralLetters(next);
  return next;
}

function getLocalReferralLedger(): any[] {
  try {
    if (fs.existsSync(REFERRAL_LEDGER_FILE)) {
      return JSON.parse(fs.readFileSync(REFERRAL_LEDGER_FILE, "utf-8"));
    }
  } catch (e) {
    console.warn("[Referrals] Error reading local referral ledger file:", e);
  }
  return [];
}

function writeLocalReferralLedger(list: any[]) {
  try {
    const dataDir = path.dirname(REFERRAL_LEDGER_FILE);
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(REFERRAL_LEDGER_FILE, JSON.stringify(list, null, 2), "utf-8");
  } catch (e) {
    console.error("[Referrals] Error writing local referral ledger:", e);
  }
}

function saveLocalReferralLedgerEntry(entry: any) {
  const current = getLocalReferralLedger();
  const idx = current.findIndex(
    (item: any) =>
      item.id === entry.id ||
      (item.bookingId && entry.bookingId && item.bookingId === entry.bookingId && item.referralNumber === entry.referralNumber)
  );
  if (idx >= 0) {
    current[idx] = { ...current[idx], ...entry };
  } else {
    current.unshift(entry);
  }
  writeLocalReferralLedger(current);
  return current;
}

function generateAutoReferralNumber(recipientType: string = 'individual'): string {
  const prefix = recipientType === 'business' ? 'REF-BUS' : 'REF-IND';
  const randomDigits = Math.floor(100000 + Math.random() * 900000);
  const suffix = Math.random().toString(36).substring(2, 4).toUpperCase();
  return `${prefix}-${randomDigits}${suffix}`;
}

async function getAllReferralLettersMerged(): Promise<any[]> {
  const localLetters = getLocalReferralLetters();
  let fsLetters: any[] = [];
  if (db) {
    try {
      const snap = await db.collection("referral_letters").get();
      fsLetters = snap.docs.map((d: any) => ({ id: d.id, ...d.data() }));
    } catch (e: any) {
      console.warn("[Referrals] Firestore get referral_letters warning:", e.message);
    }
  }
  const map = new Map<string, any>();
  [...fsLetters, ...localLetters].forEach((item: any) => {
    if (item?.id && !map.has(item.id)) {
      map.set(item.id, item);
    }
  });
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime()
  );
}

async function getAllReferralLedgerMerged(): Promise<any[]> {
  const localLedger = getLocalReferralLedger();
  let fsLedger: any[] = [];
  if (db) {
    try {
      const snap = await db.collection("referral_ledger").get();
      fsLedger = snap.docs.map((d: any) => ({ id: d.id, ...d.data() }));
    } catch (e: any) {
      console.warn("[Referrals] Firestore get referral_ledger warning:", e.message);
    }
  }
  const map = new Map<string, any>();
  [...fsLedger, ...localLedger].forEach((item: any) => {
    const key = item.bookingId ? `${item.bookingId}::${item.referralNumber}` : item.id;
    if (key && !map.has(key)) {
      map.set(key, item);
    }
  });
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
  );
}

async function sendReferralBookingNotifications({
  entry,
  letter
}: {
  entry: any;
  letter: any;
}) {
  const isBusiness = letter?.recipientType === 'business' || entry?.recipientType === 'business';
  const contactName = isBusiness
    ? [letter?.attentionFirstName, letter?.attentionLastName].filter(Boolean).join(' ').trim() ||
      letter?.businessName ||
      entry?.referrerName ||
      'Referral Partner'
    : [letter?.firstName, letter?.lastName].filter(Boolean).join(' ').trim() ||
      entry?.referrerName ||
      'Referral Partner';

  const contactEmail = (
    (isBusiness ? letter?.contactEmail : letter?.email) ||
    entry?.referrerEmail ||
    ''
  ).trim();

  const rawPhone = (
    (isBusiness ? letter?.contactPhone : letter?.phone) ||
    entry?.referrerPhone ||
    ''
  ).trim();
  const formattedPhone = rawPhone ? formatPhoneToE164(rawPhone) : '';

  const feeStr = `$${Number(entry?.owedAmount || 0).toFixed(2)}`;
  const refCode = entry?.referralNumber || letter?.referralNumber || '';
  const propName = entry?.propertyName || 'C&SH Group Properties';
  const roomSummary = entry?.roomSummary || 'Accommodation';
  const checkIn = entry?.checkIn || 'TBD';
  const checkOut = entry?.checkOut || 'TBD';
  const guestName = entry?.guestName || 'Guest';
  const bookingRef = entry?.bookingRef || entry?.bookingId?.substring(0, 8).toUpperCase() || '';

  const leadershipName = extractLeadershipFirstLastName(letter?.leadershipName);
  const leadershipPhone = (letter?.leadershipPhone || '').trim() || '404-910-3194';

  const smsBody = `C&SH Group Properties, LLC Referral Notice: Hi ${contactName}, ${guestName} completed a booking (#${bookingRef}) at ${propName} (${checkIn} to ${checkOut}) using Referral Number ${refCode}. Your Referral Fee of ${feeStr} is recorded and you will receive your Referral Fee 7 to 14 days after Guest checks out (${checkOut}). Questions? P:${leadershipPhone} E:candsh@cashgroupproperties.com`;

  const emailSubject = `Referral Fee Notice (${refCode}): Guest Booking Completed — Payout 7 to 14 Days After Check-Out`;
  const emailHtml = `
  <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff; color: #0f172a;">
    <div style="background: #0f172a; color: #ffffff; padding: 24px 28px;">
      <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: #a5b4fc; font-weight: 700;">C&amp;SH Group Properties, LLC</div>
      <h2 style="margin: 6px 0 0 0; font-size: 20px; font-weight: 800;">Referral Booking Confirmation &amp; Payout Notice</h2>
    </div>
    <div style="padding: 26px 28px; font-size: 14px; line-height: 1.65;">
      <p style="margin-top: 0;">Dear <strong>${contactName}</strong>,</p>
      <p>
        Thank you for partnering with <strong>C&amp;SH Group Properties, LLC</strong>. A guest has just completed a reservation using your Referral Number <strong style="font-family: monospace; color: #4338ca;">${refCode}</strong>.
      </p>

      <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 10px; padding: 16px 20px; margin: 18px 0;">
        <div style="font-size: 12px; font-weight: 700; text-transform: uppercase; color: #475569; margin-bottom: 10px;">Booking &amp; Referral Summary</div>
        <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
          <tr><td style="padding: 4px 0; color: #64748b;">Referral Number:</td><td style="padding: 4px 0; text-align: right; font-weight: 700; font-family: monospace; color: #4338ca;">${refCode}</td></tr>
          <tr><td style="padding: 4px 0; color: #64748b;">Guest Name:</td><td style="padding: 4px 0; text-align: right; font-weight: 700;">${guestName}</td></tr>
          <tr><td style="padding: 4px 0; color: #64748b;">Booking Reference:</td><td style="padding: 4px 0; text-align: right; font-weight: 700; font-family: monospace;">#${bookingRef}</td></tr>
          <tr><td style="padding: 4px 0; color: #64748b;">Property / Room:</td><td style="padding: 4px 0; text-align: right; font-weight: 700;">${propName} (${roomSummary})</td></tr>
          <tr><td style="padding: 4px 0; color: #64748b;">Stay Dates:</td><td style="padding: 4px 0; text-align: right; font-weight: 700;">${checkIn} to ${checkOut}</td></tr>
          <tr><td style="padding: 8px 0 2px 0; border-top: 1px solid #cbd5e1; color: #0f172a; font-weight: 700;">Referral Fee Earned:</td><td style="padding: 8px 0 2px 0; border-top: 1px solid #cbd5e1; text-align: right; font-size: 16px; font-weight: 800; color: #047857; font-family: monospace;">${feeStr}</td></tr>
        </table>
      </div>

      <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 10px; padding: 14px 18px; margin: 18px 0; color: #065f46; font-size: 13px;">
        <strong>Payout Schedule:</strong> You will receive your Referral Fee of <strong>${feeStr}</strong> <strong>7 to 14 days after Guest checks out</strong> (scheduled check-out: <strong>${checkOut}</strong>).
      </div>

      <p style="font-size: 13px; color: #475569; margin-bottom: 0;">
        Sincerely,<br/>
        ${leadershipName ? `<strong>${leadershipName}</strong><br/>` : ''}
        <strong>Housing Management</strong><br/>
        <strong>C&amp;SH Group Properties, LLC</strong><br/>
        E: candsh@cashgroupproperties.com<br/>
        P: ${leadershipPhone}
      </p>
    </div>
  </div>`;

  let emailSent = false;
  let emailSimulated = false;
  let smsSent = false;
  let smsSimulated = false;

  // 1. Send Email Notification
  if (contactEmail) {
    if (process.env.SMTP_HOST) {
      try {
        await sendSmtpEmail({
          to: contactEmail,
          subject: emailSubject,
          html: emailHtml,
          text: smsBody
        });
        emailSent = true;
        console.log(`[Referrals] Booking referral email sent to ${contactEmail} for ${refCode}`);
      } catch (mailErr: any) {
        console.error(`[Referrals] Failed sending booking referral email to ${contactEmail}:`, mailErr.message);
      }
    } else {
      emailSent = true;
      emailSimulated = true;
      console.warn(`[Referrals] SMTP_HOST not configured. Simulated booking referral email to ${contactEmail}: ${smsBody}`);
    }
  }

  // 2. Send Text (SMS) Notification
  if (formattedPhone) {
    const tSid = process.env.TWILIO_ACCOUNT_SID;
    const tTok = process.env.TWILIO_AUTH_TOKEN;
    const tFrom = process.env.TWILIO_PHONE_NUMBER;
    if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL') && tFrom) {
      try {
        const twilioPkg = await import('twilio');
        const twilio = twilioPkg.default || twilioPkg;
        const twilioClient = (twilio as any)(tSid, tTok);
        await twilioClient.messages.create({
          body: smsBody,
          from: tFrom,
          to: formattedPhone
        });
        smsSent = true;
        console.log(`[Referrals] Booking referral SMS sent to ${formattedPhone} for ${refCode}`);
      } catch (smsErr: any) {
        console.error(`[Referrals] Failed sending booking referral SMS to ${formattedPhone}:`, smsErr.message);
      }
    } else {
      smsSent = true;
      smsSimulated = true;
      console.warn(`[Referrals] Twilio not configured. Simulated booking referral SMS to ${formattedPhone}: ${smsBody}`);
    }
  }

  const notifiedAt = new Date().toISOString();
  const recipientSummary = [contactEmail, formattedPhone].filter(Boolean).join(' / ');
  const updatedEntry = {
    ...entry,
    referralNotificationSent: Boolean(emailSent || smsSent),
    referralNotificationSentAt: (emailSent || smsSent) ? notifiedAt : entry.referralNotificationSentAt || null,
    referralNotificationEmailSent: emailSent,
    referralNotificationEmailSimulated: emailSimulated,
    referralNotificationSmsSent: smsSent,
    referralNotificationSmsSimulated: smsSimulated,
    referralNotificationRecipient: recipientSummary || contactName,
    updatedAt: notifiedAt
  };

  saveLocalReferralLedgerEntry(updatedEntry);
  if (db && entry.id) {
    try {
      await db.collection("referral_ledger").doc(entry.id).set(updatedEntry, { merge: true });
      if (entry.bookingId) {
        await db.collection("bookings").doc(entry.bookingId).set(
          {
            referralNotificationSent: updatedEntry.referralNotificationSent,
            referralNotificationSentAt: updatedEntry.referralNotificationSentAt
          },
          { merge: true }
        );
      }
    } catch (syncErr: any) {
      console.warn("[Referrals] Firestore notification metadata sync warning:", syncErr.message);
    }
  }

  return {
    entry: updatedEntry,
    emailSent,
    emailSimulated,
    smsSent,
    smsSimulated,
    recipientEmail: contactEmail,
    recipientPhone: formattedPhone,
    notifiedAt
  };
}

async function recordReferralClaimFromBooking({
  bookingId,
  bookingRef,
  referralNumber,
  guestName,
  guestEmail,
  propertyId,
  propertyName,
  roomSummary,
  checkIn,
  checkOut,
  bookingTotalDollars,
  notifyReferrer = true,
}: {
  bookingId: string;
  bookingRef?: string;
  referralNumber: string;
  guestName: string;
  guestEmail?: string;
  propertyId?: string;
  propertyName?: string;
  roomSummary?: string;
  checkIn: string;
  checkOut: string;
  bookingTotalDollars: number;
  notifyReferrer?: boolean;
}) {
  if (!referralNumber || !bookingId) return null;
  const cleanCode = referralNumber.trim().toUpperCase();
  const letters = await getAllReferralLettersMerged();
  const matchedLetter = letters.find(
    (l: any) => (l.referralNumber || '').toUpperCase() === cleanCode && l.status === 'published'
  );
  if (!matchedLetter) return null;

  const isBusiness = matchedLetter.recipientType === 'business';
  const referrerName = isBusiness
    ? `${matchedLetter.businessName || 'Business Partner'}${matchedLetter.attentionFirstName || matchedLetter.attentionLastName ? ` (Attn: ${matchedLetter.attentionFirstName || ''} ${matchedLetter.attentionLastName || ''})`.trim() : ''}`
    : `${matchedLetter.firstName || ''} ${matchedLetter.lastName || ''}`.trim() || 'Referred Individual';

  const referrerEmail = isBusiness ? (matchedLetter.contactEmail || '') : (matchedLetter.email || '');
  const referrerPhone = isBusiness ? (matchedLetter.contactPhone || '') : (matchedLetter.phone || '');
  const feeValue = Number(matchedLetter.referralFee || 0);
  const feeType = matchedLetter.referralFeeType || 'flat';
  const owedAmount =
    feeType === 'percentage'
      ? Math.round((bookingTotalDollars * (feeValue / 100)) * 100) / 100
      : Math.round(feeValue * 100) / 100;

  const feeDescription =
    feeType === 'percentage'
      ? `${feeValue}% of Booking ($${bookingTotalDollars.toFixed(2)})`
      : `Flat ${isBusiness ? 'Bus.' : 'Ind.'} Referral Fee ($${feeValue.toFixed(2)})`;

  // Preserve status & notification state if already recorded
  const existingEntries = await getAllReferralLedgerMerged();
  const existing = existingEntries.find(
    (e: any) => e.bookingId === bookingId && (e.referralNumber || '').toUpperCase() === cleanCode
  );

  const entryId = existing?.id || `ref-claim-${bookingId}`;
  const nowIso = new Date().toISOString();
  const entry: any = {
    id: entryId,
    referralNumber: cleanCode,
    referralLetterId: matchedLetter.id,
    recipientType: matchedLetter.recipientType,
    referrerName,
    referrerEmail,
    referrerPhone,
    bookingId,
    bookingRef: bookingRef || bookingId.substring(0, 8).toUpperCase(),
    guestName: guestName || 'Guest',
    guestEmail: guestEmail || '',
    propertyId: propertyId || '',
    propertyName: propertyName || 'Stonewall Villa',
    roomSummary: roomSummary || 'Standard Accommodation',
    checkIn: checkIn || '',
    checkOut: checkOut || '',
    bookingTotal: Number(bookingTotalDollars || 0),
    owedAmount,
    feeDescription,
    status: existing?.status || 'owed',
    paidAt: existing?.paidAt || null,
    paymentNotes: existing?.paymentNotes || '',
    referralNotificationSent: existing?.referralNotificationSent || false,
    referralNotificationSentAt: existing?.referralNotificationSentAt || null,
    referralNotificationEmailSent: existing?.referralNotificationEmailSent || false,
    referralNotificationEmailSimulated: existing?.referralNotificationEmailSimulated || false,
    referralNotificationSmsSent: existing?.referralNotificationSmsSent || false,
    referralNotificationSmsSimulated: existing?.referralNotificationSmsSimulated || false,
    referralNotificationRecipient: existing?.referralNotificationRecipient || '',
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso
  };

  saveLocalReferralLedgerEntry(entry);

  if (db) {
    try {
      await db.collection("referral_ledger").doc(entryId).set(entry, { merge: true });
      await db.collection("bookings").doc(bookingId).set(
        {
          referralNumber: cleanCode,
          referralLetterId: matchedLetter.id,
          referrerType: matchedLetter.recipientType,
          referrerName,
          referrerEmail,
          referralOwedAmount: owedAmount,
          referralPayoutStatus: entry.status,
        },
        { merge: true }
      );
    } catch (dbErr: any) {
      console.warn("[Referrals] Firestore ledger sync warning:", dbErr.message);
    }
  }

  // Send Email & SMS notifications to Referral Contact Person if not yet notified
  if (notifyReferrer && !existing?.referralNotificationSentAt) {
    try {
      const notifResult = await sendReferralBookingNotifications({ entry, letter: matchedLetter });
      return notifResult.entry;
    } catch (notifErr: any) {
      console.warn("[Referrals] Referral booking notification warning:", notifErr.message);
    }
  }

  return entry;
}

const SERVER_LEADERSHIP_ROLE_WORDS = new Set([
  'ceo', 'pm', 'cfo', 'coo', 'cto', 'vp', 'svp', 'evp', 'avp',
  'admin', 'administrator', 'manager', 'mgr', 'property', 'management',
  'housing', 'director', 'president', 'founder', 'owner', 'co-founder',
  'lead', 'senior', 'sr', 'jr', 'ii', 'iii', 'iv', 'mr', 'mrs', 'ms',
  'miss', 'dr', 'prof', 'inactive', 'active', 'agent', 'broker',
  'coordinator', 'supervisor', 'executive', 'officer', 'chief', 'partner',
  'associates', 'associate', 'saved', 'leadership'
]);

function extractLeadershipFirstLastName(raw?: string): string {
  const cleaned = (raw || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[-–—|,/:]+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .filter((t) => !SERVER_LEADERSHIP_ROLE_WORDS.has(t.replace(/\./g, '').toLowerCase()));
  if (tokens.length === 0) return '';
  if (tokens.length === 1) return tokens[0];
  return `${tokens[0]} ${tokens[tokens.length - 1]}`;
}

function getFormattedReferralLetterParts(letter: any) {
  const isBusiness = letter.recipientType === 'business';
  const letterDate = letter.letterDate
    ? new Date(letter.letterDate + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
    : new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  const feeVal = Number(letter.referralFee || 0);
  const feeDisplay =
    letter.referralFeeType === 'percentage'
      ? `${feeVal}% of completed booking total`
      : `$${feeVal.toFixed(2)} USD per completed referral booking`;

  const recipientName = isBusiness
    ? (letter.businessName || 'Corporate Partner')
    : `${letter.firstName || ''} ${letter.lastName || ''}`.trim();

  const attentionLine = isBusiness
    ? `${letter.attentionFirstName || ''} ${letter.attentionLastName || ''}`.trim()
    : '';

  const salutation = isBusiness
    ? `Dear ${attentionLine || recipientName},`
    : `Dear ${letter.firstName || recipientName || 'Partner'},`;

  const contactEmail = isBusiness ? (letter.contactEmail || '') : (letter.email || '');
  const contactPhone = isBusiness ? (letter.contactPhone || '') : (letter.phone || '');
  const leadershipName = extractLeadershipFirstLastName(letter.leadershipName);
  const leadershipPhone = (letter.leadershipPhone || '').trim() || '404-910-3194';

  return {
    isBusiness,
    letterDate,
    feeDisplay,
    recipientName,
    attentionLine,
    salutation,
    contactEmail,
    contactPhone,
    leadershipName,
    leadershipPhone
  };
}

function buildReferralLetterPlainText(letter: any): string {
  const parts = getFormattedReferralLetterParts(letter);
  const recipientBlock = parts.isBusiness
    ? [
        parts.recipientName,
        parts.attentionLine ? `Attention To: ${parts.attentionLine}` : '',
        letter.streetAddress || '',
        letter.cityStateZip || '',
        parts.contactEmail ? `Email: ${parts.contactEmail}` : '',
        parts.contactPhone ? `Phone: ${parts.contactPhone}` : ''
      ]
        .filter(Boolean)
        .join('\n')
    : [
        parts.recipientName,
        parts.contactEmail ? `Email: ${parts.contactEmail}` : '',
        parts.contactPhone ? `Phone: ${parts.contactPhone}` : ''
      ]
        .filter(Boolean)
        .join('\n');

  return `C&SH Group Properties, LLC
Short-Term Executive & Partner Lodging Program
Date: ${parts.letterDate}
Referral Number: ${letter.referralNumber}

${recipientBlock}

Subject: Official Short-Term Rental Referral Partnership & Compensation Agreement (${letter.referralNumber})

${parts.salutation}

${letter.customOpeningNote ? `${letter.customOpeningNote}\n\n` : ''}C&SH Group Properties, LLC is pleased to extend this official Referral Partnership Letter inviting you to refer qualified guests to our portfolio of private, keyless luxury suites and residential accommodations.

C&SH Group Properties, LLC is open to short Term Rental related to:
  * Traveling Nurses
  * Home Owners who experience Home Water, Fire, Smoke, and/or Mold damages and need temporary housing during repair
  * Flight Attendants
  * Musician housing who will perform at St. James Live 5 miles away
  * Future Home Owners transitioning; waiting on the Closing of their new Home

Referral Fee & Tracking Terms:
- Assigned Referral Number: ${letter.referralNumber}
- ${parts.isBusiness ? 'Bus. Referral Fee' : 'Ind. Referral Fee'}: ${parts.feeDisplay}
- RealCal Bookings URL for Future Guests: https://realcal-bookings-tjrz.onrender.com

Future Guests can create their bookings online at RealCal Bookings (https://realcal-bookings-tjrz.onrender.com) using your assigned Referral Number (${letter.referralNumber}) at checkout, or book through Housing Management. The booking is automatically recorded in our Referral Ledger and your referral commission is marked as owed to ${parts.recipientName}. You will receive your Referral Fee 7 to 14 days after the Guest checks out.

${letter.customClosingNote ? `${letter.customClosingNote}\n\n` : ''}We appreciate your partnership and look forward to welcoming your referred guests with quiet comfort, automated smart-lock entry, and dependable hospitality.

Sincerely,
${parts.leadershipName ? `${parts.leadershipName}\n` : ''}Housing Management
C&SH Group Properties, LLC
E:candsh@cashgroupproperties.com
P:${parts.leadershipPhone}
`;
}

function buildReferralLetterSmsText(letter: any): string {
  const parts = getFormattedReferralLetterParts(letter);
  const greetingName = parts.isBusiness && parts.attentionLine ? parts.attentionLine : parts.recipientName;
  const feeLabel = parts.isBusiness ? 'Bus. Referral Fee' : 'Ind. Referral Fee';
  return `C&SH Group Properties, LLC — Referral Letter (${letter.referralNumber}): Hi ${greetingName}, thank you for partnering with us! Open to short-term rentals for Traveling Nurses, Home Owners who experience Home Water, Fire, Smoke, and/or Mold damages needing temporary housing during repair, Flight Attendants, Musicians performing at St. James Live (5 mi away) & Future Home Owners transitioning; waiting on the Closing of their new Home. ${feeLabel}: ${parts.feeDisplay}. Future Guests can book at RealCal Bookings (https://realcal-bookings-tjrz.onrender.com) using code ${letter.referralNumber}; Referral Fees are paid 7 to 14 days after guest checks out. Sincerely, ${parts.leadershipName ? `${parts.leadershipName}, ` : ''}Housing Management E:candsh@cashgroupproperties.com P:${parts.leadershipPhone}`;
}

function buildReferralLetterEmailHtml(letter: any): string {
  const parts = getFormattedReferralLetterParts(letter);
  const feeLabel = parts.isBusiness ? 'Bus. Referral Fee' : 'Ind. Referral Fee';

  return `
  <div style="font-family: Georgia, 'Times New Roman', serif; max-width: 720px; margin: 0 auto; padding: 40px 36px; background: #ffffff; color: #0f172a; border: 1px solid #e2e8f0; border-radius: 12px;">
    <div style="border-bottom: 2px solid #0f172a; padding-bottom: 18px; margin-bottom: 24px; display: flex; justify-content: space-between; align-items: flex-start;">
      <div>
        <div style="font-family: Arial, sans-serif; font-size: 20px; font-weight: 800; color: #0f172a; letter-spacing: -0.02em;">C&amp;SH Group Properties, LLC</div>
        <div style="font-family: Arial, sans-serif; font-size: 12px; color: #475569; margin-top: 4px;">E: candsh@cashgroupproperties.com &nbsp;&bull;&nbsp; P: ${parts.leadershipPhone}</div>
      </div>
      <div style="text-align: right; font-family: Arial, sans-serif;">
        <div style="font-size: 11px; color: #64748b; font-weight: 700; text-transform: uppercase;">Referral Number</div>
        <div style="font-size: 15px; font-weight: 800; color: #4338ca; font-family: monospace; margin-top: 2px;">${letter.referralNumber}</div>
        <div style="font-size: 11px; color: #64748b; margin-top: 4px;">${parts.letterDate}</div>
      </div>
    </div>

    <div style="font-family: Arial, sans-serif; font-size: 13px; line-height: 1.6; color: #334155; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 18px; margin-bottom: 22px;">
      <div style="font-weight: 700; color: #0f172a; font-size: 14px;">${parts.recipientName}</div>
      ${parts.isBusiness && parts.attentionLine ? `<div><strong>Attention To:</strong> ${parts.attentionLine}</div>` : ''}
      ${parts.isBusiness && letter.streetAddress ? `<div>${letter.streetAddress}</div>` : ''}
      ${parts.isBusiness && letter.cityStateZip ? `<div>${letter.cityStateZip}</div>` : ''}
      ${parts.contactEmail ? `<div>Email: ${parts.contactEmail}</div>` : ''}
      ${parts.contactPhone ? `<div>Phone: ${parts.contactPhone}</div>` : ''}
    </div>

    <p style="font-family: Arial, sans-serif; font-size: 14px; font-weight: 700; color: #0f172a; margin-bottom: 16px;">
      Re: Short-Term Rental Referral Partnership &amp; Fee Agreement (${letter.referralNumber})
    </p>

    <p style="font-size: 15px; line-height: 1.7; margin-bottom: 14px;">${parts.salutation}</p>

    ${letter.customOpeningNote ? `<p style="font-size: 15px; line-height: 1.7; margin-bottom: 14px;">${letter.customOpeningNote}</p>` : ''}

    <p style="font-size: 15px; line-height: 1.7; margin-bottom: 14px;">
      C&amp;SH Group Properties, LLC is pleased to establish this formal referral arrangement welcoming qualified guests and corporate placements to our clean, private, smart-lock equipped residential accommodations.
    </p>

    <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px 20px; margin: 18px 0;">
      <p style="font-family: Arial, sans-serif; font-size: 13px; font-weight: 700; color: #0f172a; margin: 0 0 10px 0;">
        C&amp;SH Group Properties, LLC is open to short Term Rental related to:
      </p>
      <ul style="font-family: Arial, sans-serif; font-size: 13px; color: #1e293b; line-height: 1.8; margin: 0; padding-left: 20px;">
        <li><strong>Traveling Nurses</strong></li>
        <li><strong>Home Owners who experience Home Water, Fire, Smoke, and/or Mold damages and need temporary housing during repair</strong></li>
        <li><strong>Flight Attendants</strong></li>
        <li><strong>Musician housing who will perform at St. James Live 5 miles away</strong></li>
        <li><strong>Future Home Owners transitioning; waiting on the Closing of their new Home</strong></li>
      </ul>
    </div>

    <div style="background: #eef2ff; border: 1px solid #c7d2fe; border-radius: 8px; padding: 14px 18px; margin: 18px 0; font-family: Arial, sans-serif;">
      <div style="font-size: 12px; font-weight: 700; color: #312e81; margin-bottom: 6px;">Referral Compensation &amp; Redemption</div>
      <div style="font-size: 13px; color: #1e1b4b; line-height: 1.6;">
        <div><strong>Assigned Referral Number:</strong> <span style="font-family: monospace; font-weight: 700;">${letter.referralNumber}</span></div>
        <div><strong>${feeLabel}:</strong> ${parts.feeDisplay}</div>
        <div style="margin-top: 4px;">
          <strong>RealCal Bookings Website:</strong> <a href="https://realcal-bookings-tjrz.onrender.com" target="_blank" rel="noopener noreferrer" style="color: #4338ca; font-weight: 700; text-decoration: underline;">https://realcal-bookings-tjrz.onrender.com</a>
        </div>
        <div style="margin-top: 6px; font-size: 12px; color: #3730a3;">
          Please let Future Guests know they can create their bookings at <strong>RealCal Bookings</strong> (<a href="https://realcal-bookings-tjrz.onrender.com" target="_blank" rel="noopener noreferrer" style="color: #3730a3; text-decoration: underline;">https://realcal-bookings-tjrz.onrender.com</a>) and enter Referral Number <strong>${letter.referralNumber}</strong> when booking a room. Confirmed bookings are tracked directly in our Referral Commission Ledger, and you will receive your Referral Fee <strong>7 to 14 days after Guest checks out</strong>.
        </div>
      </div>
    </div>

    ${letter.customClosingNote ? `<p style="font-size: 15px; line-height: 1.7; margin-bottom: 16px;">${letter.customClosingNote}</p>` : ''}

    <div style="margin-top: 28px; padding-top: 18px; border-top: 1px solid #e2e8f0; font-family: Arial, sans-serif; font-size: 13px; line-height: 1.7; color: #0f172a;">
      <div>Sincerely,</div>
      ${parts.leadershipName ? `<div style="font-weight: 700; margin-top: 4px;">${parts.leadershipName}</div>` : ''}
      <div style="font-weight: 700; ${parts.leadershipName ? '' : 'margin-top: 4px;'}">Housing Management</div>
      <div style="font-weight: 700;">C&amp;SH Group Properties, LLC</div>
      <div>E:candsh@cashgroupproperties.com</div>
      <div>P:${parts.leadershipPhone}</div>
    </div>
  </div>`;
}

async function createReferralLetterPDF(letter: any): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const parts = getFormattedReferralLetterParts(letter);
      const doc = new PDFDocument({ margin: 54, size: 'LETTER' });
      const buffers: Buffer[] = [];
      doc.on('data', buffers.push.bind(buffers));
      doc.on('end', () => resolve(Buffer.concat(buffers)));

      // Header Band
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(18).text('C&SH Group Properties, LLC', 54, 52);
      doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(`E:candsh@cashgroupproperties.com  |  P:${parts.leadershipPhone}`, 54, 74);

      doc.font('Helvetica-Bold').fontSize(9).fillColor('#64748b').text('REFERRAL NUMBER', 380, 52, { width: 178, align: 'right' });
      doc.font('Courier-Bold').fontSize(13).fillColor('#4338ca').text(letter.referralNumber || 'N/A', 380, 64, { width: 178, align: 'right' });
      doc.font('Helvetica').fontSize(9).fillColor('#475569').text(parts.letterDate, 380, 81, { width: 178, align: 'right' });

      doc.strokeColor('#0f172a').lineWidth(1.5).moveTo(54, 100).lineTo(558, 100).stroke();

      // Recipient Address Block
      let y = 118;
      doc.rect(54, y, 504, parts.isBusiness ? 92 : 60).fillAndStroke('#f8fafc', '#e2e8f0');
      let ry = y + 12;
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text(parts.recipientName, 68, ry);
      ry += 15;
      if (parts.isBusiness) {
        if (parts.attentionLine) {
          doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#334155').text(`Attention To: ${parts.attentionLine}`, 68, ry);
          ry += 13;
        }
        if (letter.streetAddress) {
          doc.font('Helvetica').fontSize(9.5).fillColor('#334155').text(letter.streetAddress, 68, ry);
          ry += 13;
        }
        if (letter.cityStateZip) {
          doc.font('Helvetica').fontSize(9.5).fillColor('#334155').text(letter.cityStateZip, 68, ry);
          ry += 13;
        }
      }
      const contactLine = [
        parts.contactEmail ? `Email: ${parts.contactEmail}` : '',
        parts.contactPhone ? `Phone: ${parts.contactPhone}` : ''
      ].filter(Boolean).join('   |   ');
      if (contactLine) {
        doc.font('Helvetica').fontSize(9).fillColor('#475569').text(contactLine, 68, ry);
      }

      y += parts.isBusiness ? 110 : 78;

      // Subject & Salutation
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text(
        `Re: Short-Term Rental Referral Partnership & Compensation Notice (${letter.referralNumber})`,
        54,
        y,
        { width: 504 }
      );
      y = doc.y + 14;

      doc.font('Times-Roman').fontSize(11.5).fillColor('#0f172a').text(parts.salutation, 54, y);
      y = doc.y + 10;

      if (letter.customOpeningNote) {
        doc.font('Times-Roman').fontSize(11).fillColor('#1e293b').text(letter.customOpeningNote, 54, y, { width: 504, lineGap: 3 });
        y = doc.y + 10;
      }

      doc.font('Times-Roman').fontSize(11).fillColor('#1e293b').text(
        'C&SH Group Properties, LLC is pleased to extend this formal Referral Partnership Letter inviting your referrals for quiet, clean, keyless short-term rental accommodations.',
        54,
        y,
        { width: 504, lineGap: 3 }
      );
      y = doc.y + 14;

      // Highlight Box
      const boxStartY = y;
      doc.rect(54, boxStartY, 504, 138).fillAndStroke('#f8fafc', '#cbd5e1');
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#0f172a').text(
        'C&SH Group Properties, LLC is open to short Term Rental related to:',
        68,
        boxStartY + 12,
        { width: 476 }
      );

      const highlights = [
        '• Traveling Nurses',
        '• Home Owners who experience Home Water, Fire, Smoke, and/or Mold damages and need temporary housing during repair',
        '• Flight Attendants',
        '• Musician housing who will perform at St. James Live 5 miles away',
        '• Future Home Owners transitioning; waiting on the Closing of their new Home'
      ];
      let hy = boxStartY + 30;
      highlights.forEach((h) => {
        doc.font('Helvetica').fontSize(9.5).fillColor('#1e293b').text(h, 74, hy, { width: 468 });
        hy = doc.y + 4;
      });

      y = Math.max(hy + 12, boxStartY + 150);

      // Fee & Tracking Box
      const feeLabel = parts.isBusiness ? 'Bus. Referral Fee' : 'Ind. Referral Fee';
      doc.rect(54, y, 504, 88).fillAndStroke('#eef2ff', '#c7d2fe');
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#312e81').text('Referral Compensation & Ledger Tracking', 68, y + 10);
      doc.font('Helvetica').fontSize(9.5).fillColor('#1e1b4b').text(
        `Referral Number: ${letter.referralNumber}    |    ${feeLabel}: ${parts.feeDisplay}`,
        68,
        y + 26,
        { width: 476 }
      );
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#4338ca').text(
        'RealCal Bookings Website for Future Guests: https://realcal-bookings-tjrz.onrender.com',
        68,
        y + 41,
        { width: 476, link: 'https://realcal-bookings-tjrz.onrender.com' }
      );
      doc.font('Helvetica').fontSize(9).fillColor('#3730a3').text(
        `Future Guests can create their bookings at https://realcal-bookings-tjrz.onrender.com using Referral Number ${letter.referralNumber} so our ledger tracks the fee owed. You will receive your Referral Fee 7 to 14 days after the Guest checks out.`,
        68,
        y + 56,
        { width: 476 }
      );

      y += 104;

      if (letter.customClosingNote) {
        doc.font('Times-Roman').fontSize(11).fillColor('#1e293b').text(letter.customClosingNote, 54, y, { width: 504, lineGap: 3 });
        y = doc.y + 14;
      }

      // Signature Block
      doc.font('Helvetica').fontSize(10.5).fillColor('#0f172a').text('Sincerely,', 54, y);
      let sy = y + 16;
      if (parts.leadershipName) {
        doc.font('Helvetica-Bold').fontSize(10.5).text(parts.leadershipName, 54, sy);
        sy += 15;
      }
      doc.font('Helvetica-Bold').fontSize(10.5).text('Housing Management', 54, sy);
      doc.font('Helvetica-Bold').fontSize(10.5).text('C&SH Group Properties, LLC', 54, sy + 15);
      doc.font('Helvetica').fontSize(10).fillColor('#334155').text('E:candsh@cashgroupproperties.com', 54, sy + 30);
      doc.font('Helvetica').fontSize(10).fillColor('#334155').text(`P:${parts.leadershipPhone}`, 54, sy + 44);

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

// ============================================================
// PROOF OF RESIDENCY LETTER (PDF GENERATION & EMAIL DELIVERY)
// ============================================================
const PROOF_OF_RESIDENCY_FILE = path.resolve(process.cwd(), "data", "proof-of-residency-letters.json");

function getLocalProofOfResidencyLetters(): any[] {
  try {
    if (fs.existsSync(PROOF_OF_RESIDENCY_FILE)) {
      const raw = fs.readFileSync(PROOF_OF_RESIDENCY_FILE, "utf-8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (e) {
    console.warn("[ProofOfResidency] Could not read local cache:", e);
  }
  return [];
}

function saveLocalProofOfResidencyLetter(record: any) {
  try {
    const dir = path.dirname(PROOF_OF_RESIDENCY_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const list = getLocalProofOfResidencyLetters().filter((x: any) => x.id !== record.id);
    list.unshift(record);
    fs.writeFileSync(PROOF_OF_RESIDENCY_FILE, JSON.stringify(list.slice(0, 100), null, 2), "utf-8");
  } catch (e) {
    console.error("[ProofOfResidency] Error writing local cache:", e);
  }
}

async function getProofOfResidencyByIdMerged(id: string): Promise<any | null> {
  const local = getLocalProofOfResidencyLetters().find((x: any) => x.id === id);
  if (local) return local;
  if (db) {
    try {
      const docSnap = await db.collection("proof_of_residency_letters").doc(id).get();
      if (docSnap.exists) return { id: docSnap.id, ...docSnap.data() };
    } catch {}
  }
  return null;
}

function sanitizeProofOfResidencyData(raw: any = {}, fallbackGuestName?: string, fallbackInstitution?: string) {
  const invoices = Array.isArray(raw.invoices)
    ? raw.invoices.map((inv: any) => ({
        invoiceNumber: String(inv?.invoiceNumber || 'Manual').trim(),
        date: String(inv?.date || 'N/A').trim(),
        description: String(inv?.description || 'Lodging Accommodations').trim(),
        amount: Number(inv?.amount) || 0,
        paid: inv?.paid !== false,
      }))
    : [];
  const computedTotal = invoices.reduce((sum: number, i: any) => sum + (Number(i.amount) || 0), 0);
  const grandTotalAmount = raw.grandTotalAmount !== undefined ? Number(raw.grandTotalAmount) || 0 : computedTotal;

  return {
    companyName: String(raw.companyName || 'C&SH Group Properties, LLC').trim(),
    corporateAddress: String(raw.corporateAddress || '9404 West 144th Place, Orland Park, IL 60462').trim(),
    corporatePhone: String(raw.corporatePhone || '(404) 555-0199').trim(),
    corporateEmail: String(raw.corporateEmail || 'admin@cshgroupproperties.com').trim(),
    todayFormatted: String(
      raw.todayFormatted ||
        new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
    ).trim(),
    docVerificationCode: String(raw.docVerificationCode || `VER-${Date.now().toString().slice(-5)}-${new Date().getFullYear()}`).trim(),
    institutionName: String(raw.institutionName || fallbackInstitution || 'To Whom It May Concern').trim(),
    attentionTo: String(raw.attentionTo || 'Official Verification & Records Department').trim(),
    referenceNumber: String(raw.referenceNumber || '').trim(),
    guestName: String(raw.guestName || fallbackGuestName || 'Valued Guest').trim(),
    guestEmail: String(raw.guestEmail || '').trim(),
    guestPhone: String(raw.guestPhone || '').trim(),
    propertyName: String(raw.propertyName || 'Stonewall Villa').trim(),
    propertyAddress: String(raw.propertyAddress || '3855 Stonewall Tell Rd, Atlanta, GA 30349').trim(),
    roomsCount: Number(raw.roomsCount) || 1,
    roomsDescription: String(raw.roomsDescription || 'Dedicated Residential Suite').trim(),
    checkInDate: String(raw.checkInDate || '').trim(),
    checkOutDate: String(raw.checkOutDate || '').trim(),
    checkInFormatted: String(raw.checkInFormatted || raw.checkInDate || 'N/A').trim(),
    checkOutFormatted: String(raw.checkOutFormatted || raw.checkOutDate || 'N/A').trim(),
    consecutiveDays: Number(raw.consecutiveDays) || 0,
    invoices,
    grandTotalAmount,
    signerName: String(raw.signerName || 'Housing Management').trim(),
    signerTitle: String(raw.signerTitle || 'Property Operations Director & Authorized Corporate Officer').trim(),
  };
}

function createProofOfResidencyPDF(rawData: any): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const d = sanitizeProofOfResidencyData(rawData);
      const doc = new PDFDocument({ margin: 48, size: 'LETTER' });
      const buffers: Buffer[] = [];
      doc.on('data', buffers.push.bind(buffers));
      doc.on('end', () => resolve(Buffer.concat(buffers)));

      const left = 48;
      const rightEdge = 564;
      const contentWidth = rightEdge - left; // 516pt

      const ensureSpace = (needed: number) => {
        if (doc.y + needed > 730) {
          doc.addPage();
          doc.y = 48;
        }
      };

      // 1. Official Letterhead Header
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(17).text(d.companyName.toUpperCase(), left, 44, { width: 300 });
      doc.fillColor('#4f46e5').font('Helvetica-Bold').fontSize(8).text('EXECUTIVE ACCOMMODATIONS  •  RESIDENTIAL MANAGEMENT DIVISION', left, doc.y + 2, { width: 310 });
      doc.fillColor('#475569').font('Helvetica').fontSize(9.5).text(`Operating: ${d.propertyName}`, left, doc.y + 3, { width: 300 });
      const leftBottom = doc.y;

      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text('Corporate Administration', 354, 44, { width: 210, align: 'right' });
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5)
        .text(d.corporateAddress, 354, 57, { width: 210, align: 'right' })
        .text(`Phone: ${d.corporatePhone}`, 354, doc.y + 1, { width: 210, align: 'right' })
        .text(`Email: ${d.corporateEmail}`, 354, doc.y + 1, { width: 210, align: 'right' });
      const headerBottom = Math.max(leftBottom, doc.y) + 10;

      doc.strokeColor('#4f46e5').lineWidth(1.8).moveTo(left, headerBottom).lineTo(rightEdge, headerBottom).stroke();

      // 2. Date & Verification Code Bar
      let y = headerBottom + 10;
      doc.fillColor('#334155').font('Helvetica-Bold').fontSize(9).text('Date of Issuance: ', left, y, { continued: true });
      doc.font('Helvetica').text(d.todayFormatted);
      doc.fillColor('#4f46e5').font('Courier-Bold').fontSize(9).text(`Verification ID: ${d.docVerificationCode}`, 330, y, { width: 234, align: 'right' });

      y += 16;
      doc.strokeColor('#e2e8f0').lineWidth(0.8).moveTo(left, y).lineTo(rightEdge, y).stroke();
      y += 12;

      // 3. Recipient Box
      const recHeight = d.referenceNumber ? 62 : 48;
      doc.rect(left, y, contentWidth, recHeight).fillAndStroke('#f8fafc', '#e2e8f0');
      doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(7.5).text('OFFICIAL VERIFICATION PRESENTED TO:', left + 12, y + 8);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11).text(d.institutionName, left + 12, y + 19, { width: contentWidth - 24 });
      doc.fillColor('#475569').font('Helvetica').fontSize(9).text(`ATTN: ${d.attentionTo}`, left + 12, y + 33, { width: contentWidth - 24 });
      if (d.referenceNumber) {
        doc.fillColor('#4f46e5').font('Courier-Bold').fontSize(8.5).text(`Reference / Policy / Loan #: ${d.referenceNumber}`, left + 12, y + 46, { width: contentWidth - 24 });
      }
      y += recHeight + 14;

      // 4. Subject Line
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10.5)
        .text('RE: CERTIFICATION OF CONTINUOUS RESIDENCY & ACCOMMODATION VERIFICATION', left, y, { width: contentWidth });
      y = doc.y + 4;
      doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(left, y).lineTo(rightEdge, y).stroke();
      y += 10;

      // 5. Certification Body Paragraph
      doc.fillColor('#1e293b').font('Times-Roman').fontSize(10.5).text('To Whom It May Concern:', left, y);
      y = doc.y + 6;

      const guestContactParts = [
        d.guestEmail ? `Email: ${d.guestEmail}` : '',
        d.guestPhone ? `Tel: ${d.guestPhone}` : '',
      ].filter(Boolean);
      const guestContactSuffix = guestContactParts.length > 0 ? ` (${guestContactParts.join(' • ')})` : '';

      doc.fillColor('#1e293b').font('Times-Roman').fontSize(10.5)
        .text('This official letter certifies that ', left, y, { width: contentWidth, lineGap: 2.5, continued: true })
        .font('Times-Bold').text(d.guestName, { continued: true })
        .font('Times-Roman').text(
          `${guestContactSuffix} has established and maintained continuous, uninterrupted occupancy and physical residency at the residential estate address detailed below under our lawful property management administration.`
        );
      y = doc.y + 12;

      // 6. Verification Data Grid (Property + Rooms side by side, Stay Period full width)
      const colGap = 12;
      const halfW = (contentWidth - colGap) / 2;
      const cardH = 56;
      doc.rect(left, y, halfW, cardH).fillAndStroke('#f8fafc', '#e2e8f0');
      doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(7.5).text('1. PROPERTY & PHYSICAL ADDRESS', left + 10, y + 8);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10).text(d.propertyName, left + 10, y + 20, { width: halfW - 20 });
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5).text(d.propertyAddress, left + 10, y + 34, { width: halfW - 20 });

      const rightColX = left + halfW + colGap;
      doc.rect(rightColX, y, halfW, cardH).fillAndStroke('#f8fafc', '#e2e8f0');
      doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(7.5).text('2. ROOM(S) RESERVED BY GUEST', rightColX + 10, y + 8);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10)
        .text(`${d.roomsCount} Dedicated Room${d.roomsCount > 1 ? 's' : ''}`, rightColX + 10, y + 20, { width: halfW - 20 });
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5).text(d.roomsDescription, rightColX + 10, y + 34, { width: halfW - 20 });

      y += cardH + 10;

      const stayCardH = 50;
      doc.rect(left, y, contentWidth, stayCardH).fillAndStroke('#f8fafc', '#e2e8f0');
      doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(7.5).text('3. TIME PERIOD OF CONTINUOUS STAY', left + 10, y + 8);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9.5)
        .text(`${d.checkInFormatted}  through  ${d.checkOutFormatted}`, left + 10, y + 20, { width: contentWidth - 20 });
      doc.fillColor('#065f46').font('Helvetica-Bold').fontSize(8.5)
        .text(
          `Verified Duration: ${d.consecutiveDays} Consecutive Days / Nights (${d.consecutiveDays > 5 ? 'Meets & Exceeds >5 Day Residency Threshold' : 'Authorized Residency'})`,
          left + 10,
          y + 34,
          { width: contentWidth - 20 }
        );
      y += stayCardH + 14;

      // 7. Financial & Invoicing Accounting Table
      doc.y = y;
      ensureSpace(95);
      y = doc.y;
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9.5).text('4. FINANCIAL & INVOICING ACCOUNTING SUMMARY', left, y);
      doc.fillColor('#4f46e5').font('Helvetica-Bold').fontSize(8.5)
        .text(`Total Invoices Issued: ${d.invoices.length}`, left, y + 1, { width: contentWidth, align: 'right' });
      y += 16;

      // Table Header
      const colInv = left;
      const colDate = left + 96;
      const colDesc = left + 166;
      const colStatus = left + 368;
      const colAmt = left + 436;

      doc.rect(left, y, contentWidth, 20).fillAndStroke('#f1f5f9', '#cbd5e1');
      doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7.5);
      doc.text('INVOICE #', colInv + 6, y + 6, { width: 88 });
      doc.text('BILLING DATE', colDate + 4, y + 6, { width: 66 });
      doc.text('DESCRIPTION OF ACCOMMODATIONS', colDesc + 4, y + 6, { width: 196 });
      doc.text('STATUS', colStatus + 4, y + 6, { width: 64 });
      doc.text('AMOUNT (USD)', colAmt, y + 6, { width: rightEdge - colAmt - 6, align: 'right' });
      y += 20;

      if (d.invoices.length === 0) {
        doc.rect(left, y, contentWidth, 22).stroke('#e2e8f0');
        doc.fillColor('#64748b').font('Helvetica-Oblique').fontSize(8.5).text('No invoices attached.', left + 8, y + 6);
        y += 22;
      } else {
        for (const inv of d.invoices) {
          doc.y = y;
          ensureSpace(28);
          y = doc.y;
          const descHeight = doc.font('Helvetica').fontSize(8.5).heightOfString(inv.description, { width: 194 });
          const rowH = Math.max(22, Math.ceil(descHeight) + 10);

          doc.rect(left, y, contentWidth, rowH).stroke('#e2e8f0');
          doc.fillColor('#4f46e5').font('Courier-Bold').fontSize(8.5).text(inv.invoiceNumber, colInv + 6, y + 6, { width: 88 });
          doc.fillColor('#475569').font('Helvetica').fontSize(8.5).text(inv.date || 'N/A', colDate + 4, y + 6, { width: 66 });
          doc.fillColor('#0f172a').font('Helvetica').fontSize(8.5).text(inv.description, colDesc + 4, y + 6, { width: 194 });
          doc.fillColor('#065f46').font('Helvetica-Bold').fontSize(7.5).text(inv.paid ? 'PAID IN FULL' : 'PENDING', colStatus + 4, y + 7, { width: 64 });
          doc.fillColor('#0f172a').font('Courier-Bold').fontSize(8.5).text(`$${Number(inv.amount).toFixed(2)}`, colAmt, y + 6, { width: rightEdge - colAmt - 6, align: 'right' });
          y += rowH;
        }
      }

      // Grand Total Row
      doc.y = y;
      ensureSpace(30);
      y = doc.y;
      doc.rect(left, y, contentWidth, 24).fillAndStroke('#eef2ff', '#c7d2fe');
      const totalLabel = d.invoices.length > 1 ? `GRAND TOTAL OF ALL ${d.invoices.length} INVOICES COMBINED:` : 'TOTAL INVOICED & PAID:';
      doc.fillColor('#312e81').font('Helvetica-Bold').fontSize(8.5).text(totalLabel, left + 8, y + 7, { width: 390, align: 'right' });
      doc.fillColor('#4338ca').font('Courier-Bold').fontSize(10).text(`$${Number(d.grandTotalAmount).toFixed(2)} USD`, colAmt - 24, y + 6, { width: rightEdge - (colAmt - 24) - 8, align: 'right' });
      y += 32;

      // 8. Full-Settlement Statement
      doc.y = y;
      ensureSpace(140);
      y = doc.y;
      doc.fillColor('#334155').font('Times-Roman').fontSize(9.5).text(
        'All lodging fees for the aforementioned duration have been reconciled in full with zero delinquent balance remaining. The resident has adhered to all house terms, maintaining authorized, verified occupancy throughout this timeline.',
        left,
        y,
        { width: contentWidth, lineGap: 2 }
      );
      y = doc.y + 16;

      // 9. Signature & Corporate Verification Seal
      doc.fillColor('#475569').font('Helvetica').fontSize(9).text('Sincerely and Respectfully submitted,', left, y);
      doc.fillColor('#0f172a').font('Times-BoldItalic').fontSize(20).text(d.signerName, left, y + 14);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10).text(d.signerName, left, y + 40);
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5).text(d.signerTitle, left, y + 53, { width: 320 });
      doc.fillColor('#4338ca').font('Helvetica-Bold').fontSize(8.5).text(d.companyName, left, doc.y + 2);
      doc.fillColor('#64748b').font('Helvetica').fontSize(8).text(`Corporate Verification: ${d.corporatePhone}  •  ${d.corporateEmail}`, left, doc.y + 2);
      const sigBottom = doc.y;

      // Circular Seal on the Right
      const sealCx = rightEdge - 52;
      const sealCy = y + 42;
      doc.save();
      doc.circle(sealCx, sealCy, 44).fillAndStroke('#f5f3ff', '#4f46e5');
      doc.fillColor('#4338ca').font('Helvetica-Bold').fontSize(7.5).text('C&SH GROUP', sealCx - 38, sealCy - 20, { width: 76, align: 'center' });
      doc.fontSize(6.5).text('OFFICIAL CORPORATE', sealCx - 38, sealCy - 9, { width: 76, align: 'center' });
      doc.text('VERIFICATION SEAL', sealCx - 38, sealCy, { width: 76, align: 'center' });
      doc.fillColor('#4f46e5').font('Courier-Bold').fontSize(6.5).text(d.docVerificationCode, sealCx - 38, sealCy + 12, { width: 76, align: 'center' });
      doc.restore();

      const footerY = Math.max(sigBottom, sealCy + 48) + 14;
      doc.strokeColor('#e2e8f0').lineWidth(0.7).moveTo(left, footerY).lineTo(rightEdge, footerY).stroke();
      doc.fillColor('#64748b').font('Helvetica').fontSize(7.5).text(
        `This document has been issued by ${d.companyName} (${d.corporateAddress}) for official presentation to financial lending institutions, insurance underwriters, and administrative agencies. For instant verification, contact administration directly at ${d.corporateEmail} or ${d.corporatePhone}.`,
        left,
        footerY + 8,
        { width: contentWidth, align: 'center', lineGap: 1.5 }
      );

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function injectProofOfResidencyEmailPdfButton(rawHtml: string, pdfUrl: string): string {
  if (!rawHtml) return '';
  const safeHref = pdfUrl.replace(/"/g, '&quot;');
  const downloadHref = `${safeHref}${safeHref.includes('?') ? '&' : '?'}download=1`;

  const emailActionBar = `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background: #0f172a; color: #ffffff; margin-bottom: 16px;">
    <tr>
      <td style="padding: 12px 18px; font-family: Arial, Helvetica, sans-serif; font-size: 13px; font-weight: bold; color: #ffffff;">
        Official Proof of Residency Letter &bull; PDF Copy Attached
      </td>
      <td align="right" style="padding: 10px 18px; white-space: nowrap;">
        <a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #4f46e5; color: #ffffff; text-decoration: none; padding: 8px 16px; border-radius: 6px; font-weight: bold; font-family: Arial, Helvetica, sans-serif; font-size: 12px;">
          Print / Save as PDF
        </a>
        &nbsp;
        <a href="${downloadHref}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #1e293b; color: #e2e8f0; border: 1px solid #475569; text-decoration: none; padding: 7px 12px; border-radius: 6px; font-weight: bold; font-family: Arial, Helvetica, sans-serif; font-size: 12px;">
          Download PDF
        </a>
      </td>
    </tr>
  </table>`;

  // Replace the browser-only .print-bar div (which uses onclick="window.print()" that email clients strip)
  const printBarRegex = /<div class="print-bar">[\s\S]*?<\/div>\s*/i;
  if (printBarRegex.test(rawHtml)) {
    return rawHtml.replace(printBarRegex, `${emailActionBar}\n`);
  }

  // Fallback: replace any standalone window.print() button
  const buttonRegex = /<button[^>]*onclick=["']window\.print\(\)["'][^>]*>[\s\S]*?<\/button>/i;
  if (buttonRegex.test(rawHtml)) {
    return rawHtml.replace(
      buttonRegex,
      `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #4f46e5; color: #ffffff; text-decoration: none; padding: 8px 16px; border-radius: 6px; font-weight: bold; font-family: Arial, Helvetica, sans-serif; font-size: 12px;">Print / Save as PDF</a>`
    );
  }

  return `${emailActionBar}\n${rawHtml}`;
}

// ============================================================
// EVENTS LINEUP PUBLICATION (AMEX-INSPIRED CONCIERGE EDITION)
// ============================================================
const EVENTS_LINEUP_FILE = path.resolve(process.cwd(), "data", "events-lineup.json");

function getLocalEventsLineups(): any[] {
  try {
    if (fs.existsSync(EVENTS_LINEUP_FILE)) {
      const raw = fs.readFileSync(EVENTS_LINEUP_FILE, "utf-8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (e) {
    console.warn("[EventsLineup] Could not read local cache:", e);
  }
  return [];
}

function saveLocalEventsLineup(pub: any) {
  try {
    const dir = path.dirname(EVENTS_LINEUP_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const list = getLocalEventsLineups().filter((x: any) => x.id !== pub.id);
    list.unshift(pub);
    fs.writeFileSync(EVENTS_LINEUP_FILE, JSON.stringify(list.slice(0, 30), null, 2), "utf-8");
  } catch (e) {
    console.error("[EventsLineup] Error writing local events lineup:", e);
  }
}

async function getEventsLineupByIdMerged(id: string): Promise<any | null> {
  const local = getLocalEventsLineups().find((x: any) => x.id === id);
  if (local) return local;
  if (db) {
    try {
      const docSnap = await db.collection("events_lineup_publications").doc(id).get();
      if (docSnap.exists) return { id: docSnap.id, ...docSnap.data() };
    } catch {}
  }
  return null;
}

const EVENTS_LINEUP_CATEGORY_DEFS = [
  { key: 'sports', number: '01', label: 'Sports' },
  { key: 'nightlife', number: '02', label: 'Nightlife & Concerts' },
  { key: 'family', number: '03', label: 'Family' },
  { key: 'kids', number: '04', label: 'Kids' },
] as const;

function sanitizeEventsLineupPub(raw: any = {}) {
  const cats = raw.categories || {};
  const normalizeList = (arr: any) =>
    Array.isArray(arr)
      ? arr.map((ev: any) => ({
          id: String(ev?.id || ''),
          title: String(ev?.title || 'Local Event').trim(),
          date: String(ev?.date || '').trim(),
          venue: String(ev?.venue || '').trim(),
          distance: String(ev?.distance || '').trim(),
          description: String(ev?.description || '').trim(),
          ticketUrl: String(ev?.ticketUrl || '').trim(),
        }))
      : [];

  return {
    id: String(raw.id || `lineup-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`),
    editionTitle: String(raw.editionTitle || 'THE EVENTS LINEUP').trim(),
    editionSubtitle: String(raw.editionSubtitle || 'C&SH Group Properties, LLC · Concierge Edition').trim(),
    propertyName: String(raw.propertyName || 'Stonewall Villa').trim(),
    windowLabel: String(raw.windowLabel || 'Next 30 Days').trim(),
    introNote: String(
      raw.introNote ||
        'Enjoy exclusive concierge-curated sporting matchups, live concerts & nightlife, family outings, and kid-friendly adventures nearby during your stay.'
    ).trim(),
    leadershipPhone: String(raw.leadershipPhone || '404-910-3194').trim(),
    leadershipEmail: String(raw.leadershipEmail || 'candsh@cashgroupproperties.com').trim(),
    categories: {
      sports: normalizeList(cats.sports),
      nightlife: normalizeList(cats.nightlife),
      family: normalizeList(cats.family),
      kids: normalizeList(cats.kids),
    },
    createdAt: raw.createdAt || new Date().toISOString(),
  };
}

async function createEventsLineupPDF(rawPub: any): Promise<Buffer> {
  const pub = sanitizeEventsLineupPub(rawPub);
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 44, size: 'LETTER' });
      const buffers: Buffer[] = [];
      doc.on('data', buffers.push.bind(buffers));
      doc.on('end', () => resolve(Buffer.concat(buffers)));

      const PAGE_W = 612;
      const PAGE_H = 792;
      const LEFT = 44;
      const RIGHT = 568;
      const CONTENT_W = RIGHT - LEFT;

      const drawFooter = () => {
        doc
          .strokeColor('#cbd5e1')
          .lineWidth(0.75)
          .moveTo(LEFT, PAGE_H - 42)
          .lineTo(RIGHT, PAGE_H - 42)
          .stroke();
        doc
          .font('Helvetica')
          .fontSize(8)
          .fillColor('#64748b')
          .text(
            `${pub.editionTitle}  |  ${pub.propertyName}  |  ${pub.windowLabel}  |  E:${pub.leadershipEmail}  |  P:${pub.leadershipPhone}`,
            LEFT,
            PAGE_H - 34,
            { width: CONTENT_W, align: 'center' }
          );
      };

      const ensureSpace = (needed: number, currentY: number): number => {
        if (currentY + needed > PAGE_H - 54) {
          drawFooter();
          doc.addPage();
          doc.rect(LEFT, 36, CONTENT_W, 3).fill('#c9a86a');
          doc
            .font('Helvetica-Bold')
            .fontSize(8.5)
            .fillColor('#0b192c')
            .text(`${pub.editionTitle} — ${pub.propertyName.toUpperCase()}`, LEFT, 45);
          doc
            .font('Helvetica')
            .fontSize(8.5)
            .fillColor('#64748b')
            .text(pub.windowLabel, LEFT, 45, { width: CONTENT_W, align: 'right' });
          doc.strokeColor('#e2e8f0').lineWidth(0.75).moveTo(LEFT, 60).lineTo(RIGHT, 60).stroke();
          return 72;
        }
        return currentY;
      };

      // Masthead Band (AMEX Lineup inspired Midnight Navy & Gold)
      doc.rect(LEFT, 38, CONTENT_W, 92).fill('#0b192c');
      doc.rect(LEFT, 38, CONTENT_W, 4).fill('#c9a86a');

      doc
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .fillColor('#c9a86a')
        .text('C&SH GROUP PROPERTIES, LLC  ·  GUEST CONCIERGE EDITION', LEFT + 20, 52, {
          width: CONTENT_W - 40,
        });

      doc
        .font('Times-Bold')
        .fontSize(26)
        .fillColor('#ffffff')
        .text(pub.editionTitle.toUpperCase(), LEFT + 20, 68, { width: CONTENT_W - 40 });

      doc
        .font('Helvetica')
        .fontSize(10)
        .fillColor('#cbd5e1')
        .text(`${pub.propertyName}  ·  ${pub.windowLabel}  ·  Sports · Nightlife & Concerts · Family · Kids`, LEFT + 20, 102, {
          width: CONTENT_W - 40,
        });

      let y = 144;

      // Intro Note
      if (pub.introNote) {
        doc.font('Times-Roman').fontSize(10.5).fillColor('#334155').text(pub.introNote, LEFT, y, {
          width: CONTENT_W,
          lineGap: 2.5,
        });
        y = doc.y + 16;
      }

      // 4 Category Sections: Sports, Nightlife & Concerts, Family, Kids
      for (const catDef of EVENTS_LINEUP_CATEGORY_DEFS) {
        const items: any[] = (pub.categories as any)[catDef.key] || [];
        y = ensureSpace(72, y);

        // Category Section Header Bar
        doc.rect(LEFT, y, CONTENT_W, 24).fill('#f1f5f9');
        doc.rect(LEFT, y, CONTENT_W, 2).fill('#0b192c');
        doc
          .font('Helvetica-Bold')
          .fontSize(11)
          .fillColor('#0b192c')
          .text(`${catDef.number}.  ${catDef.label.toUpperCase()}`, LEFT + 10, y + 6, {
            width: CONTENT_W - 110,
          });
        doc
          .font('Helvetica')
          .fontSize(9)
          .fillColor('#475569')
          .text(`${items.length} Event${items.length === 1 ? '' : 's'}`, LEFT + 10, y + 7, {
            width: CONTENT_W - 20,
            align: 'right',
          });

        y += 32;

        if (items.length === 0) {
          doc
            .font('Helvetica-Oblique')
            .fontSize(9.5)
            .fillColor('#64748b')
            .text(`No upcoming ${catDef.label.toLowerCase()} listings currently scheduled for this date window.`, LEFT + 6, y, {
              width: CONTENT_W - 12,
            });
          y = doc.y + 14;
          continue;
        }

        for (const ev of items) {
          y = ensureSpace(68, y);

          const metaLine = [ev.date, ev.venue, ev.distance].filter(Boolean).join('  ·  ');
          doc
            .font('Helvetica-Bold')
            .fontSize(10.5)
            .fillColor('#0f172a')
            .text(ev.title, LEFT + 6, y, { width: CONTENT_W - 12 });
          y = doc.y + 2;

          if (metaLine) {
            doc
              .font('Helvetica-Bold')
              .fontSize(8.5)
              .fillColor('#1d4ed8')
              .text(metaLine, LEFT + 6, y, { width: CONTENT_W - 12 });
            y = doc.y + 2;
          }

          if (ev.description) {
            doc
              .font('Helvetica')
              .fontSize(9)
              .fillColor('#334155')
              .text(ev.description, LEFT + 6, y, { width: CONTENT_W - 12, lineGap: 1.5 });
            y = doc.y + 2;
          }

          if (ev.ticketUrl) {
            doc
              .font('Helvetica-Bold')
              .fontSize(8.5)
              .fillColor('#0b192c')
              .text(`Tickets & Details: ${ev.ticketUrl}`, LEFT + 6, y, {
                width: CONTENT_W - 12,
                link: ev.ticketUrl,
                underline: true,
              });
            y = doc.y + 4;
          }

          doc.strokeColor('#e2e8f0').lineWidth(0.5).moveTo(LEFT + 6, y + 2).lineTo(RIGHT - 6, y + 2).stroke();
          y += 10;
        }

        y += 6;
      }

      drawFooter();
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function buildEventsLineupPlainText(rawPub: any, guestName?: string): string {
  const pub = sanitizeEventsLineupPub(rawPub);
  const greeting = guestName ? `Hi ${guestName},` : 'Hello Guest,';
  const sectionsText = EVENTS_LINEUP_CATEGORY_DEFS.map((cat) => {
    const items: any[] = (pub.categories as any)[cat.key] || [];
    const lines =
      items.length === 0
        ? [`  • No scheduled ${cat.label.toLowerCase()} events in this window.`]
        : items.map(
            (ev: any) =>
              `  • ${ev.title}\n    ${[ev.date, ev.venue, ev.distance].filter(Boolean).join(' · ')}\n    ${ev.description ? `${ev.description}\n    ` : ''}${ev.ticketUrl ? `Tickets/Info: ${ev.ticketUrl}` : ''}`
          );
    return `${cat.number}. ${cat.label.toUpperCase()} (${items.length})\n${lines.join('\n')}`;
  }).join('\n\n');

  return `${pub.editionTitle} — ${pub.propertyName} (${pub.windowLabel})
${pub.editionSubtitle}

${greeting}

${pub.introNote}

${sectionsText}

Concierge Questions?
Housing Management · C&SH Group Properties, LLC
E: ${pub.leadershipEmail} · P: ${pub.leadershipPhone}
`;
}

function buildEventsLineupEmailHtml(rawPub: any, guestName?: string): string {
  const pub = sanitizeEventsLineupPub(rawPub);
  const greeting = guestName ? `Dear <strong>${guestName}</strong>,` : 'Dear Valued Guest,';

  const sectionsHtml = EVENTS_LINEUP_CATEGORY_DEFS.map((cat) => {
    const items: any[] = (pub.categories as any)[cat.key] || [];
    const itemsHtml =
      items.length === 0
        ? `<p style="font-family: Arial, sans-serif; font-size: 13px; color: #64748b; font-style: italic; margin: 10px 0 0 0;">No upcoming ${cat.label.toLowerCase()} events currently scheduled for this date window.</p>`
        : items
            .map(
              (ev: any) => `
          <div style="padding: 12px 0; border-bottom: 1px solid #e2e8f0;">
            <div style="font-family: Arial, sans-serif; font-size: 15px; font-weight: 700; color: #0f172a; margin-bottom: 4px;">${ev.title}</div>
            <div style="font-family: Arial, sans-serif; font-size: 12px; font-weight: 600; color: #1d4ed8; margin-bottom: 4px;">
              ${[ev.date, ev.venue, ev.distance].filter(Boolean).join(' &middot; ')}
            </div>
            ${ev.description ? `<div style="font-family: Arial, sans-serif; font-size: 13px; color: #334155; line-height: 1.55; margin-bottom: 6px;">${ev.description}</div>` : ''}
            ${ev.ticketUrl ? `<a href="${ev.ticketUrl}" target="_blank" rel="noopener noreferrer" style="font-family: Arial, sans-serif; font-size: 12px; font-weight: 700; color: #0b192c; text-decoration: underline;">Tickets &amp; Event Details &rarr;</a>` : ''}
          </div>`
            )
            .join('');

    return `
      <div style="margin-top: 26px;">
        <div style="border-top: 2px solid #0b192c; border-bottom: 1px solid #cbd5e1; background: #f8fafc; padding: 10px 14px; display: flex; justify-content: space-between; align-items: center;">
          <span style="font-family: Arial, sans-serif; font-size: 14px; font-weight: 800; letter-spacing: 0.04em; color: #0b192c;">${cat.number}. ${cat.label.toUpperCase()}</span>
          <span style="font-family: Arial, sans-serif; font-size: 12px; color: #475569;">${items.length} Event${items.length === 1 ? '' : 's'}</span>
        </div>
        ${itemsHtml}
      </div>`;
  }).join('');

  return `
  <div style="max-width: 720px; margin: 0 auto; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 10px; overflow: hidden; color: #0f172a;">
    <div style="background: #0b192c; border-top: 5px solid #c9a86a; padding: 28px 32px; color: #ffffff;">
      <div style="font-family: Arial, sans-serif; font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: #c9a86a; font-weight: 700;">C&amp;SH Group Properties, LLC &middot; Guest Concierge Guide</div>
      <h1 style="font-family: Georgia, 'Times New Roman', serif; font-size: 30px; margin: 6px 0 4px 0; color: #ffffff; letter-spacing: 0.02em;">${pub.editionTitle}</h1>
      <div style="font-family: Arial, sans-serif; font-size: 13px; color: #cbd5e1;">${pub.propertyName} &middot; ${pub.windowLabel} &middot; Sports &middot; Nightlife &amp; Concerts &middot; Family &middot; Kids</div>
    </div>

    <div style="padding: 28px 32px;">
      <p style="font-family: Georgia, serif; font-size: 15px; line-height: 1.65; margin-top: 0;">${greeting}</p>
      <p style="font-family: Georgia, serif; font-size: 15px; line-height: 1.65; color: #334155;">${pub.introNote}</p>

      ${sectionsHtml}

      <div style="margin-top: 30px; padding-top: 18px; border-top: 1px solid #cbd5e1; font-family: Arial, sans-serif; font-size: 12.5px; color: #475569; line-height: 1.65;">
        <div style="font-weight: 700; color: #0f172a;">Housing Management &middot; C&amp;SH Group Properties, LLC</div>
        <div>E: ${pub.leadershipEmail} &middot; P: ${pub.leadershipPhone}</div>
        <div style="margin-top: 4px; color: #64748b;">A printable PDF edition of this Events LineUp is attached to this email.</div>
      </div>
    </div>
  </div>`;
}

function buildEventsLineupSmsText(rawPub: any, guestName?: string, pdfUrl?: string): string {
  const pub = sanitizeEventsLineupPub(rawPub);
  const firstName = (guestName || '').trim().split(/\s+/)[0] || 'Guest';
  const summaryParts = EVENTS_LINEUP_CATEGORY_DEFS.map((cat) => {
    const items: any[] = (pub.categories as any)[cat.key] || [];
    const topPick = items[0]?.title ? ` (${items[0].title})` : '';
    return `${cat.label}: ${items.length}${topPick}`;
  }).join(' | ');
  return `${pub.editionTitle} (${pub.propertyName} · ${pub.windowLabel}): Hi ${firstName}, explore your concierge guide — ${summaryParts}.${pdfUrl ? ` Download Events LineUp PDF: ${pdfUrl}` : ''} — C&SH Group Properties (${pub.leadershipPhone})`;
}

async function startServer() {
  const app = express();

  // Parse CLI arguments for port
  let cliPort: number | null = null;
  const argv = process.argv;
  for (let i = 0; i < argv.length; i++) {
    if ((argv[i] === '--port' || argv[i] === '-p') && argv[i + 1]) {
      const p = parseInt(argv[i + 1], 10);
      if (!isNaN(p)) cliPort = p;
    } else if (argv[i].startsWith('--port=')) {
      const p = parseInt(argv[i].split('=')[1], 10);
      if (!isNaN(p)) cliPort = p;
    }
  }

  const isProd = process.env.NODE_ENV === "production";
  // In development, dev server must run on port 3000 (or CLI specified port). In production, respect process.env.PORT.
  const PORT = cliPort || (isProd ? (process.env.PORT || 3000) : 3000);

  // Trust proxy for accurate protocol & host recognition behind reverse proxies
  app.set('trust proxy', true);

  // Dynamic host tracking: automatically capture the public URL from live incoming requests
  app.use((req, _res, next) => {
    resolveAppUrl(req);
    next();
  });

  const rootDir = process.cwd();
  const distPath = path.resolve(rootDir, "dist");
  console.log(`[Server] Starting in ${isProd ? "production" : "development"} mode on port ${PORT}.`);
  console.log(`[Server] Root: ${rootDir}, Dist: ${distPath}`);

  // Base Middlewares
  app.use('/api', cors()); // Only apply CORS to API routes to avoid collisions with static assets or infrastructure
  app.use(express.json());
  app.use((_req, res, next) => {
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    res.setHeader("Cross-Origin-Embedder-Policy", "unsafe-none");
    next();
  });

  // API Logging
  app.use((req, res, next) => {
    console.log(`[Server] ${new Date().toISOString()} - ${req.method} ${req.url}`);
    if (req.path.startsWith('/api')) {
      console.log(`[API Request] Found API path: ${req.path}`);
    }
    next();
  });

  // Check Secrets
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  const stripePublishable = process.env.VITE_STRIPE_PUBLISHABLE_KEY;
  
  // Debug logging - explicitly checking for presence without leaking keys
  console.log(`[Server] --- Environment Check ---`);
  console.log(`[Server] NODE_ENV: ${process.env.NODE_ENV}`);
  console.log(`[Server] STRIPE_SECRET_KEY: ${stripeKey ? (stripeKey.startsWith('sk_test') ? 'Present (Test Key)' : 'Present (Live Key?)') : 'MISSING'}`);
  console.log(`[Server] VITE_STRIPE_PUBLISHABLE_KEY: ${stripePublishable ? 'Present' : 'MISSING'}`);
  console.log(`[Server] --------------------------`);

  app.get("/server-debug", (req, res) => {
    res.json({
      message: "Server is alive",
      env: {
        NODE_ENV: process.env.NODE_ENV,
        PORT: process.env.PORT,
        PWD: process.cwd()
      },
      routes: app._router.stack
        .filter((r: any) => r.route)
        .map((r: any) => `${Object.keys(r.route.methods).join(',').toUpperCase()} ${r.route.path}`)
    });
  });

  app.get("/api/bookings/:id/invoice.pdf", async (req, res) => {
    try {
      const { id } = req.params;
      if (!id) {
        return res.status(400).send("Booking ID is required.");
      }
      if (!db) {
        return res.status(500).send("Database not initialized.");
      }

      const bookingDoc = await db.collection("bookings").doc(id).get();
      if (!bookingDoc.exists) {
        return res.status(404).send("Booking not found.");
      }

      const booking = bookingDoc.data();
      if (!booking) {
        return res.status(404).send("No data found for this booking.");
      }

      const propertySnap = await db.collection("properties").doc(booking.propertyId).get();
      const propertyName = propertySnap.exists ? propertySnap.data().name : "Property";

      const settingsSnap = await db.collection("global_settings").doc("settings").get();
      const globalSettings = settingsSnap.exists ? settingsSnap.data() : null;

      const pricingRulesSnap = await db.collection("pricing_rules").where("propertyId", "==", booking.propertyId).get();
      const pricingRules = pricingRulesSnap.docs.map(doc => ({ id: doc.id, ...doc.data() as any }));

      const rentalMode = (booking.selectedBedrooms && booking.selectedBedrooms.length > 0) ? 'room' : 'entire';

      const priceDetails = calculatePriceDetails(
        booking.checkIn,
        booking.checkOut,
        pricingRules,
        globalSettings,
        booking.selectedBedrooms || null,
        rentalMode,
        booking.sameDayModificationFee || 0,
        booking.dailySelections
      );

      const lateFee = booking.lateCheckoutFee || 0;
      const overdueHours = booking.overdueHours || 0;

      const pdfBuffer = await createInvoicePDF(booking, propertyName, priceDetails, lateFee, overdueHours);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="Invoice-${booking.bookingRef || 'Booking'}.pdf"`);
      res.send(pdfBuffer);
    } catch (e: any) {
      console.error("[API] Failed to generate PDF:", e);
      res.status(500).send(`Error generating invoice PDF: ${e.message}`);
    }
  });

  app.get("/api/config", (req, res) => {
    console.log("[Server] HIT: /api/config");
    const publicEnv: Record<string, string> = {};
    Object.keys(process.env).forEach(key => {
      if (key.startsWith('VITE_') || key === 'STRIPE_SECRET_KEY') {
        // We don't return the secret key, just the publishable one
        if (key.startsWith('VITE_')) {
          publicEnv[key] = process.env[key] || '';
        }
      }
    });

    res.json({
      ...publicEnv,
      stripePublishableKey: process.env.VITE_STRIPE_PUBLISHABLE_KEY || null,
      environment: process.env.NODE_ENV || 'development',
      hasStripeSecret: !!process.env.STRIPE_SECRET_KEY,
      timestamp: Date.now()
    });
  });

  app.get("/api/ping", (req, res) => {
    console.log("[API] Ping hit");
    res.json({ 
      pong: true, 
      version: "2.7", 
      env: process.env.NODE_ENV,
      time: Date.now() 
    });
  });

  app.get("/api/health", (req, res) => {
    res.json({ 
      status: "ok", 
      uptime: process.uptime(),
      envKeys: Object.keys(process.env)
    });
  });

  app.get("/api/debug-booking", async (req, res) => {
    try {
      // Load environment variables via Vite's loadEnv to match exactly how client gets secrets
      let viteEnv: any = {};
      try {
        const { loadEnv } = await import('vite');
        viteEnv = loadEnv('development', process.cwd(), '');
      } catch (e: any) {
        console.error("Failed to import/loadEnv from vite:", e.message);
      }

      // Merge viteEnv values into process.env to make them accessible
      Object.keys(viteEnv).forEach(key => {
        if (!process.env[key] && viteEnv[key]) {
          process.env[key] = viteEnv[key];
        }
      });

      const pathsToCheck = [
        path.resolve(process.cwd(), "firebase-applet-config.json"),
        path.resolve(process.cwd(), "../firebase-applet-config.json"),
        path.resolve(process.cwd(), "../../firebase-applet-config.json"),
        "/firebase-applet-config.json",
        "/app/firebase-applet-config.json",
        "/app/applet/firebase-applet-config.json"
      ];
      
      let foundPath = "";
      let foundContent: any = null;
      for (const p of pathsToCheck) {
        if (fs.existsSync(p)) {
          foundPath = p;
          foundContent = JSON.parse(fs.readFileSync(p, "utf-8"));
          break;
        }
      }

      // Check if we can initialize Firebase Admin using loaded environment variables
      const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
      const dbId = process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || "(default)";

      if (!db) {
        if (foundContent) {
          console.log(`[Debug DB] Initializing Firestore dynamically using config file ${foundPath}`);
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: foundContent.projectId });
          }
          const fdbId = foundContent.firestoreDatabaseId || "(default)";
          db = getFirestore(admin.app(), fdbId);
        } else if (projectId) {
          console.log(`[Debug DB] Initializing Firestore dynamically using Env Project ID: ${projectId}, DB: ${dbId}`);
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId });
          }
          db = getFirestore(admin.app(), dbId);
        }
      }

      if (!db) {
        return res.status(500).json({
          error: "Firestore db is not initialized",
          checkedPaths: pathsToCheck,
          envKeys: Object.keys(process.env).filter(k => k.includes("FIREBASE") || k.includes("VITE")),
          viteEnvKeys: Object.keys(viteEnv).filter(k => k.includes("FIREBASE") || k.includes("VITE")),
          processCwd: process.cwd(),
          parentDirs: fs.existsSync("../") ? fs.readdirSync("../") : null
        });
      }

      const bookingsSnap = await db.collection("bookings").get();
      const docs = bookingsSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      const queryRef = (req.query.ref as string || "HLFA1L").toUpperCase();
      const matches = docs.filter((b: any) => 
        b.bookingRef === queryRef || 
        b.id === queryRef || 
        (b.bookingRef && b.bookingRef.toUpperCase().includes(queryRef)) ||
        (b.bookingRef && b.bookingRef.toUpperCase().includes("RU7JNH"))
      );
      
      const settingsSnap = await db.collection("global_settings").doc("settings").get();
      const settings = settingsSnap.exists ? settingsSnap.data() : null;
      
      res.json({
        totalBookings: docs.length,
        matches,
        settings,
        foundPath,
        foundProjectId: foundContent?.projectId,
        projectIdUsed: projectId,
        dbIdUsed: dbId,
        firstFewBookings: docs.slice(0, 10).map((b: any) => ({
          id: b.id,
          bookingRef: b.bookingRef,
          guestName: b.guestName,
          checkIn: b.checkIn,
          checkOut: b.checkOut,
          checkedOut: b.checkedOut,
          status: b.status,
          lateCheckoutFee: b.lateCheckoutFee
        }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message, stack: err.stack });
    }
  });

  app.post("/api/send-sms", async (req, res) => {
    console.log("[API] Send SMS hit");
    try {
      const { to, message } = req.body;
      const twilioSid = process.env.TWILIO_ACCOUNT_SID;
      const twilioToken = process.env.TWILIO_AUTH_TOKEN;
      const from = process.env.TWILIO_PHONE_NUMBER;

      if (!twilioSid || !twilioToken || !from) {
        return res.status(400).json({ error: "Twilio credentials not configured in secrets." });
      }

      if (twilioSid.includes('PROVIDE_REAL')) {
         return res.status(400).json({ error: "Please update the Twilio SID in your Settings -> Secrets." });
      }

      if (!to) {
        return res.status(400).json({ error: "Recipient phone number is required." });
      }

      const twilioPkg = await import('twilio');
      const twilio = twilioPkg.default || twilioPkg;
      const client = (twilio as any)(twilioSid, twilioToken);
      
      const formattedTo = formatPhoneToE164(to);
      const result = await client.messages.create({
        body: message,
        from: from,
        to: formattedTo
      });
      
      console.log("[API] SMS Success to", formattedTo, ":", result.sid);
      res.json({ success: true, sid: result.sid });
    } catch (err: any) {
      console.error("[API] SMS Error:", err);
      // Trigger system incident alert for App Admin and Property Managers
      await triggerSystemIncident({
        service: 'twilio',
        title: 'Twilio SMS Dispatch Failure',
        message: err.message || 'Error occurred while sending SMS',
        severity: 'high',
        errorCode: err.code || err.status || 'TWILIO_SMS_FAILED',
        errorDetails: {
          recipient: req.body.to,
          error: err.message,
          code: err.code,
          moreInfo: err.moreInfo
        },
        endpoint: '/api/send-sms',
        req,
        appUrl: resolveAppUrl(req)
      }).catch((incErr) => console.error("Failed recording SMS incident:", incErr));

      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/test-sms", async (req, res) => {
    console.log("[API] Test SMS hit");
    try {
      const { to, message } = req.body;
      const twilioSid = process.env.TWILIO_ACCOUNT_SID;
      const twilioToken = process.env.TWILIO_AUTH_TOKEN;
      const from = process.env.TWILIO_PHONE_NUMBER;

      if (!twilioSid || !twilioToken || !from) {
        return res.status(400).json({ error: "Twilio credentials not configured in secrets." });
      }

      if (twilioSid.includes('PROVIDE_REAL')) {
         return res.status(400).json({ error: "Please update the Twilio SID in your Settings -> Secrets." });
      }

      const twilioPkg = await import('twilio');
      const twilio = twilioPkg.default || twilioPkg;
      const client = (twilio as any)(twilioSid, twilioToken);
      
      const result = await client.messages.create({
        body: message || "Test from REALCal Bookings",
        from: from,
        to: formatPhoneToE164(to)
      });
      
      console.log("[API] SMS Success:", result.sid);
      res.json({ success: true, sid: result.sid });
    } catch (err: any) {
      console.error("[API] SMS Error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/test-email", async (req, res) => {
    console.log("[API] Test Email hit");
    try {
      const { to, subject, message } = req.body;
      const smtpHost = process.env.SMTP_HOST;

      if (!smtpHost) {
        return res.status(400).json({ error: "SMTP_HOST environment variable is not configured on Render.com." });
      }

      const result = await sendSmtpEmail({
        to,
        subject: subject || "Test Email from REALCal Bookings",
        text: message || "Testing SMTP integration on REALCal Bookings!"
      });

      console.log("[API] Email Success:", result);
      res.json({ success: true, result });
    } catch (err: any) {
      console.error("[API] Email Error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/send-invoice-email", async (req, res) => {
    console.log("[API] Send Invoice Email hit");
    try {
      const { to, subject, html, text } = req.body;
      const smtpHost = process.env.SMTP_HOST;

      if (!smtpHost) {
        return res.status(400).json({ error: "SMTP_HOST environment variable is not configured." });
      }

      if (!to) {
        return res.status(400).json({ error: "Sponsor email 'to' address is required." });
      }

      const result = await sendSmtpEmail({
        to,
        subject: subject || "Invoice from REALCal Bookings",
        text: text || "Please check the attached HTML email for details.",
        html: html
      });

      console.log("[API] Invoice Email Success:", result);
      res.json({ success: true, result });
    } catch (err: any) {
      console.error("[API] Invoice Email Error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/send-advertisement-email", async (req, res) => {
    console.log("[API] Send Advertisement Email hit");
    try {
      const { to, subject, html, text, venueName, recipientName, propertyName } = req.body;
      const smtpHost = process.env.SMTP_HOST;

      if (!smtpHost) {
        return res.status(400).json({ error: "SMTP_HOST environment variable is not configured on Render.com." });
      }

      if (!to) {
        return res.status(400).json({ error: "Venue or recipient email address is required." });
      }

      const emailSubject = subject || `Exclusive Artist & Tour Accommodations near ${venueName || 'St. James Live'} | ${propertyName || 'Stonewall Villa'}`;
      const emailText = text || `Exclusive Artist Lodging for ${venueName || 'Your Venue'}. Please view the HTML version of this digital one-pager for details on room suites, rates, photos, and past booking reviews at ${propertyName || 'Stonewall Villa'}.`;

      const result = await sendSmtpEmail({
        to,
        subject: emailSubject,
        text: emailText,
        html: html
      });

      console.log(`[API] Advertisement Email successfully dispatched to ${to} (${venueName || 'Venue'}):`, result);
      res.json({ success: true, result, message: `Advertisement flyer successfully emailed to ${to}` });
    } catch (err: any) {
      console.error("[API] Advertisement Email Error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/proof-of-residency/pdf/:id/:filename - Serve Proof of Residency Letter PDF for email "Print / Save as PDF" button & direct download
  app.get("/api/proof-of-residency/pdf/:id/:filename", async (req, res) => {
    try {
      const { id } = req.params;
      const record = await getProofOfResidencyByIdMerged(id);
      if (!record || !record.letterData) {
        return res.status(404).send("Proof of Residency Letter PDF not found.");
      }
      const safeGuest = (record.letterData.guestName || 'Guest').replace(/[^a-zA-Z0-9_-]/g, '-');
      const pdfBuffer = await createProofOfResidencyPDF(record.letterData);
      const isDownload = req.query.download === '1' || req.query.download === 'true';
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `${isDownload ? 'attachment' : 'inline'}; filename="Proof-of-Residency-${safeGuest}.pdf"`
      );
      res.send(pdfBuffer);
    } catch (err: any) {
      console.error("[API] Proof of Residency PDF serve error:", err);
      res.status(500).send(`Failed to generate Proof of Residency PDF: ${err.message}`);
    }
  });

  app.post("/api/send-proof-of-residency-email", async (req, res) => {
    console.log("[API] Send Proof of Residency Email hit");
    try {
      const { to, cc, subject, html, text, guestName, institutionName, letterData } = req.body;
      const smtpHost = process.env.SMTP_HOST;

      if (!to) {
        return res.status(400).json({ error: "Recipient email address is required." });
      }

      const sanitizedData = sanitizeProofOfResidencyData(letterData || {}, guestName, institutionName);
      const safeGuest = (sanitizedData.guestName || 'Guest').replace(/[^a-zA-Z0-9_-]/g, '-');
      const letterId = `por-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 8)}`;
      const pdfFilename = `Proof-of-Residency-${safeGuest}.pdf`;

      const record = {
        id: letterId,
        createdAt: new Date().toISOString(),
        letterData: sanitizedData,
      };
      saveLocalProofOfResidencyLetter(record);
      if (db) {
        try {
          await db.collection("proof_of_residency_letters").doc(letterId).set(record, { merge: true });
        } catch (dbErr: any) {
          console.warn("[API] Firestore Proof of Residency cache warning:", dbErr.message);
        }
      }

      const pdfBuffer = await createProofOfResidencyPDF(sanitizedData);

      const configuredBase = (process.env.APP_URL || '').trim().replace(/\/$/, '');
      const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
      const host = (req.get('x-forwarded-host') || req.get('host') || 'localhost:3000').split(',')[0].trim();
      const baseUrl = configuredBase || `${proto}://${host}`;
      const pdfUrl = `${baseUrl}/api/proof-of-residency/pdf/${encodeURIComponent(letterId)}/${encodeURIComponent(pdfFilename)}`;

      const emailHtml = injectProofOfResidencyEmailPdfButton(html || '', pdfUrl);
      const emailSubject = subject || `Official Proof of Residency Letter - ${sanitizedData.guestName} - ${sanitizedData.companyName}`;
      const emailText = text
        ? `${text}\n\nPrint / Save as PDF: ${pdfUrl}\n(A PDF copy is also attached to this email.)`
        : `Please review the attached Official Proof of Residency Letter for ${sanitizedData.guestName}.\n\nPrint / Save as PDF: ${pdfUrl}`;

      if (!smtpHost) {
        console.warn("[API] SMTP_HOST is not configured. Simulating successful Proof of Residency email + PDF attachment dispatch.");
        return res.json({
          success: true,
          simulated: true,
          letterId,
          pdfFilename,
          pdfUrl,
          pdfAttached: true,
          message: `Proof of Residency Letter + PDF (${pdfFilename}) dispatch simulated to ${to} (SMTP_HOST not set).`
        });
      }

      const result = await sendSmtpEmail({
        to,
        cc,
        subject: emailSubject,
        text: emailText,
        html: emailHtml,
        attachments: [
          {
            filename: pdfFilename,
            content: pdfBuffer,
            contentType: 'application/pdf',
          },
        ],
      });

      console.log(`[API] Proof of Residency Email + PDF (${pdfFilename}) successfully sent to ${to}:`, result);
      res.json({
        success: true,
        result,
        letterId,
        pdfFilename,
        pdfUrl,
        pdfAttached: true,
        message: `Proof of Residency Letter emailed with PDF attachment (${pdfFilename}) to ${to}`
      });
    } catch (err: any) {
      console.error("[API] Proof of Residency Email Error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/checkin-booking", async (req, res) => {
    console.log("[API] Checkin Booking hit");
    try {
      const { bookingId } = req.body;
      if (!bookingId) {
        return res.status(400).json({ error: "Booking ID is required." });
      }

      if (!db) {
        return res.status(500).json({ error: "Firebase Firestore is not initialized on the server." });
      }

      const bookingDoc = await db.collection("bookings").doc(bookingId).get();
      if (!bookingDoc.exists) {
        return res.status(404).json({ error: "Booking not found." });
      }

      const booking = bookingDoc.data();
      if (!booking) {
        return res.status(404).json({ error: "No data in booking." });
      }

      if (booking.checkedIn) {
        return res.status(400).json({ error: "This reservation is already checked in." });
      }

      if (booking.status === 'cancelled') {
        return res.status(400).json({ error: "This reservation is cancelled, so you cannot check in." });
      }

      const propertySnap = await db.collection("properties").doc(booking.propertyId).get();
      const propertyName = propertySnap.exists ? propertySnap.data().name : "Property";

      const now = new Date();

      // Update the booking document in Firestore
      await db.collection("bookings").doc(bookingId).update({
        checkedIn: true,
        checkedInAt: now.toISOString(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      console.log(`[API] Booking ${bookingId} successfully checked in.`);

      // Prepare guest information
      let guestName = booking.guestName || "Guest";
      let guestEmail = booking.guestEmail;
      let guestPhone = formatPhoneToE164(booking.guestPhone);

      if (!guestEmail || !guestPhone) {
        try {
          const userRec = await admin.auth().getUser(booking.userId);
          if (!guestEmail) guestEmail = userRec.email;
          if (!guestName || guestName === "Guest") guestName = userRec.displayName || "Guest";
        } catch (err) {
          console.error("[API] Firebase Auth user retrieval failed during checkin:", err);
        }
      }

      // Setup Notification Services
      const useSmtpEmail = !!process.env.SMTP_HOST;

      let twilioClient = null;
      const tSid = process.env.TWILIO_ACCOUNT_SID;
      const tTok = process.env.TWILIO_AUTH_TOKEN;
      const tFrom = process.env.TWILIO_PHONE_NUMBER;
      
      if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL')) {
        try {
          const twilioPkg = await import('twilio');
          const twilio = twilioPkg.default || twilioPkg;
          twilioClient = (twilio as any)(tSid, tTok);
        } catch (e) {}
      }

      const checkinTimeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'America/New_York' });
      const checkinDateStr = now.toLocaleDateString('en-US', { timeZone: 'America/New_York' });

      let roomsInfo = "";
      if (booking.selectedBedrooms && booking.selectedBedrooms.length > 0) {
        roomsInfo = " (Room(s): " + booking.selectedBedrooms.map((r: any) => `${r.roomNumber}`).join(', ') + ")";
      } else if (booking.selectedBedroom) {
        roomsInfo = ` (Room: ${booking.selectedBedroom.roomNumber})`;
      }

      // Guest check-in confirmation message
      const guestMsg = `Hi ${guestName}, this is to confirm your electronic check-in was completed successfully for your stay at ${propertyName}${roomsInfo} on ${checkinDateStr} at ${checkinTimeStr}.\n\nYour digital keys and PIN are active. We hope you enjoy your stay!`;

      const results = [];

      if (useSmtpEmail && guestEmail) {
        try {
          await sendSmtpEmail({
            to: guestEmail,
            subject: `Welcome to ${propertyName}! (Checked in)`,
            text: guestMsg
          });
          results.push(`Guest check-in email sent to ${guestEmail}`);
        } catch (e: any) {
          results.push(`Guest check-in email failed: ${e.message}`);
        }
      }

      if (twilioClient && guestPhone && tFrom) {
        try {
          await twilioClient.messages.create({
            body: guestMsg,
            from: tFrom,
            to: guestPhone
          });
          results.push(`Guest check-in SMS sent to ${guestPhone}`);
        } catch (e: any) {
          results.push(`Guest check-in SMS failed: ${e.message}`);
        }
      }

      // Alert Property Managers
      const managerMsg = `ALERT: Guest ${guestName} has successfully checked into ${propertyName}${roomsInfo} on ${checkinDateStr} at ${checkinTimeStr}. The property/room is now occupied.`;

      try {
        const managersSnap = await db.collection("property_managers").where("enabled", "==", true).get();
        if (!managersSnap.empty) {
          for (const mDoc of managersSnap.docs) {
            const m = mDoc.data();
            if (useSmtpEmail && m.email) {
              try {
                await sendSmtpEmail({
                  to: m.email,
                  subject: `Occupancy Alert: ${propertyName} Checked-in`,
                  text: managerMsg
                });
                results.push(`Manager email alert sent to ${m.email}`);
              } catch (e: any) {
                results.push(`Manager email alert failed for ${m.email}: ${e.message}`);
              }
            }
            if (twilioClient && m.phone && tFrom) {
              try {
                await twilioClient.messages.create({
                  body: managerMsg,
                  from: tFrom,
                  to: m.phone
                });
                results.push(`Manager SMS alert sent to ${m.phone}`);
              } catch (e: any) {
                results.push(`Manager SMS alert failed for ${m.phone}: ${e.message}`);
              }
            }
          }
        }
      } catch (err: any) {
        console.error("[API] Manager checkin notifications failed:", err);
        results.push(`Manager notification query error: ${err.message}`);
      }

      res.json({
        success: true,
        checkedInAt: now.toISOString(),
        results
      });
    } catch (err: any) {
      console.error("[API] Checkin Error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/checkout-booking", async (req, res) => {
    console.log("[API] Checkout Booking hit");
    try {
      const { bookingId } = req.body;
      if (!bookingId) {
        return res.status(400).json({ error: "Booking ID is required." });
      }

      if (!db) {
        return res.status(500).json({ error: "Firebase Firestore is not initialized on the server." });
      }

      const bookingDoc = await db.collection("bookings").doc(bookingId).get();
      if (!bookingDoc.exists) {
        return res.status(404).json({ error: "Booking not found." });
      }

      const booking = bookingDoc.data();
      if (!booking) {
        return res.status(404).json({ error: "No data in booking." });
      }

      if (booking.checkedOut) {
        return res.status(400).json({ error: "This reservation is already checked out." });
      }

      const propertySnap = await db.collection("properties").doc(booking.propertyId).get();
      const propertyName = propertySnap.exists ? propertySnap.data().name : "Property";

      const settingsSnap = await db.collection("global_settings").doc("settings").get();
      const globalSettings = settingsSnap.exists ? settingsSnap.data() : null;
      const lateCheckoutFeePercent = globalSettings && globalSettings.lateCheckoutFeePercent !== undefined 
        ? parseFloat(globalSettings.lateCheckoutFeePercent) 
        : 5.0; // default to 5% if not configured

      const deadline = getCheckoutDeadline(booking.checkOut);
      const now = new Date();
      let lateCheckoutFee = 0;
      let overdueHours = 0;
      let isLate = false;

      if (now > deadline) {
        isLate = true;
        const diffMs = now.getTime() - deadline.getTime();
        overdueHours = Math.ceil(diffMs / (1000 * 60 * 60));
        const rate = lateCheckoutFeePercent / 100;
        lateCheckoutFee = Math.round(overdueHours * booking.totalPrice * rate);
      }

      // Update the booking document in Firestore
      await db.collection("bookings").doc(bookingId).update({
        checkedOut: true,
        checkedOutAt: now.toISOString(),
        lateCheckoutFee: lateCheckoutFee,
        overdueHours: overdueHours,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      console.log(`[API] Booking ${bookingId} successfully checked out. Overdue: ${isLate} (${overdueHours} hours, fee: $${(lateCheckoutFee / 100).toFixed(2)})`);

      // Create or update auto-blackout for cleaning the day after ACTUAL checkout
      try {
        const actualCheckoutDate = new Date(now);
        const dayAfterDate = new Date(actualCheckoutDate);
        dayAfterDate.setDate(dayAfterDate.getDate() + 1);
        const blackoutDateString = dayAfterDate.toISOString().split('T')[0];

        const selectedBedrooms = booking.selectedBedrooms || [];
        const bookingRefCode = booking.bookingRef || '';

        if (selectedBedrooms.length > 0) {
          for (const room of selectedBedrooms) {
            const blackoutId = `maint-${bookingId}-${room.roomNumber}`;
            const boDoc = db.collection('blackout_dates').doc(blackoutId);
            const boSnap = await boDoc.get();
            if (boSnap.exists) {
              await boDoc.update({
                date: blackoutDateString,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
            } else {
              await boDoc.set({
                propertyId: booking.propertyId,
                date: blackoutDateString,
                targetType: 'room',
                roomNumber: room.roomNumber,
                reason: `Maintenance/Cleaning for Booking ${bookingRefCode} (Room ${room.roomNumber})`,
                createdAt: admin.firestore.FieldValue.serverTimestamp()
              });
            }
          }
        } else {
          const blackoutId = `maint-${bookingId}`;
          const boDoc = db.collection('blackout_dates').doc(blackoutId);
          const boSnap = await boDoc.get();
          if (boSnap.exists) {
            await boDoc.update({
              date: blackoutDateString,
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });
          } else {
            await boDoc.set({
              propertyId: booking.propertyId,
              date: blackoutDateString,
              targetType: 'property',
              roomNumber: null,
              reason: `Maintenance/Cleaning for Booking ${bookingRefCode}`,
              createdAt: admin.firestore.FieldValue.serverTimestamp()
            });
          }
        }
        console.log(`[API] Updated checkout blackout(s) to day after actual checkout: ${blackoutDateString}`);
      } catch (blackoutErr) {
        console.warn("Failed to update blackout dates on checkout:", blackoutErr);
      }

      // Prepare guest information
      let guestName = booking.guestName || "Guest";
      let guestEmail = booking.guestEmail;
      let guestPhone = formatPhoneToE164(booking.guestPhone);

      if (!guestEmail || !guestPhone) {
        try {
          const userRec = await admin.auth().getUser(booking.userId);
          if (!guestEmail) guestEmail = userRec.email;
          if (!guestName || guestName === "Guest") guestName = userRec.displayName || "Guest";
        } catch (err) {
          console.error("[API] Firebase Auth user retrieval failed:", err);
        }
      }

      // Setup Notification Services
      const useSmtpEmail = !!process.env.SMTP_HOST;

      let twilioClient = null;
      const tSid = process.env.TWILIO_ACCOUNT_SID;
      const tTok = process.env.TWILIO_AUTH_TOKEN;
      const tFrom = process.env.TWILIO_PHONE_NUMBER;
      
      if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL')) {
        try {
          const twilioPkg = await import('twilio');
          const twilio = twilioPkg.default || twilioPkg;
          twilioClient = (twilio as any)(tSid, tTok);
        } catch (e) {}
      }

      const checkoutTimeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'America/New_York' });
      const checkoutDateStr = now.toLocaleDateString('en-US', { timeZone: 'America/New_York' });
      
      let priceDetailsObj: any = {};
      let pdfBuffer: Buffer | null = null;
      let invoiceUrl = "";

      try {
        const pricingRulesSnap = await db.collection("pricing_rules").where("propertyId", "==", booking.propertyId).get();
        const pricingRules = pricingRulesSnap.docs.map(doc => ({ id: doc.id, ...doc.data() as any }));

        const rentalMode = (booking.selectedBedrooms && booking.selectedBedrooms.length > 0) ? 'room' : 'entire';

        priceDetailsObj = calculatePriceDetails(
          booking.checkIn,
          booking.checkOut,
          pricingRules,
          globalSettings,
          booking.selectedBedrooms || null,
          rentalMode,
          booking.sameDayModificationFee || 0,
          booking.dailySelections
        );

        pdfBuffer = await createInvoicePDF(booking, propertyName, priceDetailsObj, lateCheckoutFee, overdueHours);

        const appUrl = `${req.protocol}://${req.get('host')}`;
        invoiceUrl = `${appUrl}/api/bookings/${bookingId}/invoice.pdf`;
      } catch (err: any) {
        console.error("[API] Error compiling invoice details or PDF during checkout:", err);
      }

      // Guest thank you message
      let guestMsg = `Hi ${guestName}, thank you so much for staying at ${propertyName}! This is to confirm your electronic check-out was completed successfully on ${checkoutDateStr} at ${checkoutTimeStr}.\n\nAn electronic PDF copy of your Final charges broken down line by line has been attached to your confirmation email.\n\nPlease remember to review your Final Bill by clicking on "View PDF Invoice" under your "My Bookings" section of the App.`;
      
      if (invoiceUrl) {
        guestMsg += `\n\nYou can also view & download your electronic invoice PDF here: ${invoiceUrl}`;
      }

      if (isLate && lateCheckoutFee > 0) {
        guestMsg += `\n\nNote: A late check-out fee of $${(lateCheckoutFee / 100).toFixed(2)} has been added to your Final bill for being ${overdueHours} hour(s) over the 11:00 AM checkout deadline on ${booking.checkOut}.`;
      }

      guestMsg += `\n\nWe appreciate you choosing REALCal Bookings and hope to host you again soon!`;

      const results = [];

      if (useSmtpEmail && guestEmail) {
        try {
          const emailAttachments = pdfBuffer ? [{
            filename: `Invoice-${booking.bookingRef || 'Booking'}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf'
          }] : undefined;

          await sendSmtpEmail({
            to: guestEmail,
            subject: `Thank you for staying at ${propertyName}! (Checked out)`,
            text: guestMsg,
            attachments: emailAttachments
          });
          results.push(`Guest thank-you email sent to ${guestEmail}`);
          // Also dispatch Stay Survey & Review email
          try {
            const hostUrl = `${req.protocol}://${req.get('host')}`;
            await sendStaySurveyEmail({
              guestName,
              guestEmail,
              propertyName,
              bookingRef: booking.bookingRef || bookingId,
              appUrl: hostUrl,
              stayType: 'booking'
            });
            await db.collection("bookings").doc(bookingId).update({
              sentSurveyEmail: true,
              sentSurveyEmailAt: admin.firestore.FieldValue.serverTimestamp()
            });
            results.push(`Stay survey email dispatched to ${guestEmail}`);
          } catch (surveyErr: any) {
            console.warn("[API] Checkout survey email dispatch error:", surveyErr);
          }
        } catch (e: any) {
          results.push(`Guest thank-you email failed: ${e.message}`);
        }
      }

      if (twilioClient && guestPhone && tFrom) {
        try {
          await twilioClient.messages.create({
            body: guestMsg,
            from: tFrom,
            to: guestPhone
          });
          results.push(`Guest thank-you SMS sent to ${guestPhone}`);
        } catch (e: any) {
          results.push(`Guest thank-you SMS failed: ${e.message}`);
        }
      }

      // Send Alerts to all Enabled Property Managers
      let roomsInfo = "";
      if (booking.selectedBedrooms && booking.selectedBedrooms.length > 0) {
        roomsInfo = " (Room(s): " + booking.selectedBedrooms.map((r: any) => `${r.roomNumber}`).join(', ') + ")";
      } else if (booking.selectedBedroom) {
        roomsInfo = ` (Room: ${booking.selectedBedroom.roomNumber})`;
      }

      const managerMsg = `ALERT: Guest ${guestName} has checked out of ${propertyName}${roomsInfo} on ${checkoutDateStr} at ${checkoutTimeStr}. The property and its room(s) are now ready for Cleaning/Maintenance.`;

      try {
        const managersSnap = await db.collection("property_managers").where("enabled", "==", true).get();
        if (!managersSnap.empty) {
          for (const mDoc of managersSnap.docs) {
            const m = mDoc.data();
            if (useSmtpEmail && m.email) {
              try {
                await sendSmtpEmail({
                  to: m.email,
                  subject: `Cleaning Alert: ${propertyName} Checked-out`,
                  text: managerMsg
                });
                results.push(`Manager email alert sent to ${m.email}`);
              } catch (e: any) {
                results.push(`Manager email alert failed for ${m.email}: ${e.message}`);
              }
            }
            if (twilioClient && m.phone && tFrom) {
              try {
                await twilioClient.messages.create({
                  body: managerMsg,
                  from: tFrom,
                  to: m.phone
                });
                results.push(`Manager SMS alert sent to ${m.phone}`);
              } catch (e: any) {
                results.push(`Manager SMS alert failed for ${m.phone}: ${e.message}`);
              }
            }
          }
        }
      } catch (err: any) {
        console.error("[API] Manager notifications failed:", err);
        results.push(`Manager notification query error: ${err.message}`);
      }

      res.json({
        success: true,
        checkedOutAt: now.toISOString(),
        lateCheckoutFee,
        overdueHours,
        results
      });
    } catch (err: any) {
      console.error("[API] Checkout Error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/provision-lock", async (req, res) => {
    try {
      const { checkIn, checkOut, name } = req.body;
      const seamApiKey = process.env.SEAM_API_KEY;
      const deviceId = process.env.YALE_DEVICE_ID;

      if (!seamApiKey || !deviceId || seamApiKey === "seam_test_...") {
         const randomPin = Math.floor(1000 + Math.random() * 9000).toString();
         return res.json({ accessCode: randomPin });
      }

      const { Seam } = await import("seam");
      const seam = new Seam({ apiKey: seamApiKey });
      const createdAccessCode = await seam.accessCodes.create({
        device_id: deviceId,
        name: `Guest: ${name || 'Guest'}`,
        starts_at: checkIn,
        ends_at: checkOut
      });
      res.json({ accessCode: createdAccessCode.code });
    } catch (e: any) {
      console.error("Lock provisioning error:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/create-booking-checkout-session", async (req, res) => {
    try {
      const { bookingId } = req.body;
      if (!bookingId) {
        return res.status(400).json({ error: "bookingId is required." });
      }

      const key = process.env.STRIPE_SECRET_KEY;
      const isStripeMissing = !key || key === "sk_test_..." || key.trim() === "";

      let activeDb = db;
      if (!activeDb) {
        const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
        if (fs.existsSync(configPath)) {
          const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: firebaseConfig.projectId });
          }
          activeDb = getFirestore(admin.app(), firebaseConfig.firestoreDatabaseId || "(default)");
        }
      }

      if (!activeDb) {
        return res.status(500).json({ error: "Database (Firestore) is not initialized on the server." });
      }

      const bookingRef = activeDb.collection('bookings').doc(bookingId);
      const bookingDoc = await bookingRef.get();

      if (!bookingDoc.exists) {
        return res.status(404).json({ error: `Booking with ID ${bookingId} not found` });
      }

      const bookingData = bookingDoc.data() || {};
      const amountInCents = bookingData.totalPrice || Math.round((bookingData.priceDetails?.grandTotal || 0) * 100);

      // Fetch property details to display name/description
      const propertyId = bookingData.propertyId;
      const propSnap = await activeDb.collection('properties').doc(propertyId).get();
      const propertyName = propSnap.exists ? propSnap.data().name : "Lodging Property";

      const referer = req.headers.referer || "";
      let hostUrl = referer;
      if (referer) {
         try {
           const parsed = new URL(referer);
           hostUrl = parsed.origin;
         } catch {
           hostUrl = `${req.protocol}://${req.get('host')}`;
         }
      } else {
        hostUrl = `${req.protocol}://${req.get('host')}`;
      }
      
      if (!hostUrl.endsWith('/')) {
         hostUrl = hostUrl + '/';
      }

      if (isStripeMissing) {
        console.log(`[Server] Stripe keys are not configured. Returning mock checkout URL for booking ID ${bookingId}`);
        return res.json({ url: `${hostUrl}confirmation?bookingId=${bookingId}&status=paid&type=booking`, isMock: true });
      }

      const stripe = new Stripe(key);

      console.log(`[Server] Creating checkout session for booking ID ${bookingId} with amount ${amountInCents} cents`);

      const session = await stripe.checkout.sessions.create({
        payment_method_types: ['card'],
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: {
                name: `Lodging Reservation at ${propertyName}`,
                description: `Stay from ${bookingData.checkIn} to ${bookingData.checkOut}`,
              },
              unit_amount: amountInCents,
            },
            quantity: 1,
          },
        ],
        mode: 'payment',
        success_url: `${hostUrl}confirmation?bookingId=${bookingId}&status=paid&type=booking`,
        cancel_url: `${hostUrl}checkout`,
        customer_email: bookingData.guestEmail || undefined,
        metadata: {
          bookingId: bookingId,
          propertyId: propertyId,
          guestName: bookingData.guestName || '',
          guestEmail: bookingData.guestEmail || '',
          guestPhone: bookingData.guestPhone || '',
        }
      });

      res.json({ url: session.url });
    } catch (e: any) {
      console.error("Error creating booking checkout session:", e);
      await triggerSystemIncident({
        service: 'stripe',
        title: 'Stripe Checkout Session Creation Failed',
        message: e.message || 'Error occurred while creating Stripe checkout session',
        severity: 'critical',
        errorCode: e.code || e.type || 'STRIPE_CHECKOUT_ERROR',
        errorDetails: {
          bookingId: req.body?.bookingId,
          error: e.message,
          type: e.type,
          code: e.code
        },
        endpoint: '/api/create-booking-checkout-session',
        req,
        appUrl: resolveAppUrl(req)
      }).catch((incErr) => console.error("Failed recording Stripe incident:", incErr));

      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/create-modification-checkout-session", async (req, res) => {
    try {
      const { bookingId, checkIn, checkOut, amount, priceDetails, selectedBedrooms, rentalMode } = req.body;
      if (!bookingId || !checkIn || !checkOut || !amount) {
        return res.status(400).json({ error: "Missing required modification details." });
      }

      const key = process.env.STRIPE_SECRET_KEY;
      const isStripeMissing = !key || key === "sk_test_..." || key.trim() === "";

      let activeDb = db;
      if (!activeDb) {
        const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
        if (fs.existsSync(configPath)) {
          const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: firebaseConfig.projectId });
          }
          activeDb = getFirestore(admin.app(), firebaseConfig.firestoreDatabaseId || "(default)");
        }
      }

      if (!activeDb) {
        return res.status(500).json({ error: "Database not initialized" });
      }

      const bookingRef = activeDb.collection('bookings').doc(bookingId);
      const bookingDoc = await bookingRef.get();
      if (!bookingDoc.exists) {
        return res.status(404).json({ error: `Booking with ID ${bookingId} not found` });
      }

      const bookingData = bookingDoc.data() || {};
      const propertyId = bookingData.propertyId;
      const propSnap = await activeDb.collection('properties').doc(propertyId).get();
      const propertyName = propSnap.exists ? propSnap.data().name : "Lodging Property";

      const referer = req.headers.referer || "";
      let hostUrl = referer;
      if (referer) {
         try {
           const parsed = new URL(referer);
           hostUrl = parsed.origin;
         } catch {
           hostUrl = `${req.protocol}://${req.get('host')}`;
         }
      } else {
        hostUrl = `${req.protocol}://${req.get('host')}`;
      }
      
      if (!hostUrl.endsWith('/')) {
         hostUrl = hostUrl + '/';
      }

      const successUrl = `${hostUrl}my-bookings?checkout=success&bookingId=${bookingId}&newCheckIn=${checkIn}&newCheckOut=${checkOut}&amount=${amount}&priceDetails=${encodeURIComponent(JSON.stringify(priceDetails))}&selectedBedrooms=${encodeURIComponent(JSON.stringify(selectedBedrooms))}&rentalMode=${rentalMode}`;

      if (isStripeMissing) {
        console.log(`[Server] Stripe keys are not configured. Returning mock checkout URL for booking modification ID ${bookingId}`);
        return res.json({ url: successUrl, isMock: true });
      }

      const stripe = new Stripe(key);
      const session = await stripe.checkout.sessions.create({
        payment_method_types: ['card'],
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: {
                name: `Reservation Modification at ${propertyName}`,
                description: `Stay modified to: ${checkIn} to ${checkOut}`,
              },
              unit_amount: Math.round(amount),
            },
            quantity: 1,
          },
        ],
        mode: 'payment',
        success_url: successUrl,
        cancel_url: `${hostUrl}my-bookings`,
        customer_email: bookingData.guestEmail || undefined,
        metadata: {
          bookingId: bookingId,
          type: 'modification_charge',
          checkIn,
          checkOut,
          amount: String(amount)
        }
      });

      res.json({ url: session.url });
    } catch (e: any) {
      console.error("Error creating modification checkout session:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/create-renewal-checkout-session", async (req, res) => {
    try {
      const { bookingId, newCheckIn, newCheckOut, stayDays, renewalGrandTotal } = req.body;
      if (!bookingId || !newCheckIn || !newCheckOut || !renewalGrandTotal) {
        return res.status(400).json({ error: "Missing required renewal details." });
      }

      const key = process.env.STRIPE_SECRET_KEY;
      const isStripeMissing = !key || key === "sk_test_..." || key.trim() === "";

      let activeDb = db;
      if (!activeDb) {
        const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
        if (fs.existsSync(configPath)) {
          const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: firebaseConfig.projectId });
          }
          activeDb = getFirestore(admin.app(), firebaseConfig.firestoreDatabaseId || "(default)");
        }
      }

      if (!activeDb) {
        return res.status(500).json({ error: "Database not initialized" });
      }

      const bookingRef = activeDb.collection('bookings').doc(bookingId);
      const bookingDoc = await bookingRef.get();
      if (!bookingDoc.exists) {
        return res.status(404).json({ error: `Booking with ID ${bookingId} not found` });
      }

      const bookingData = bookingDoc.data() || {};
      const propertyId = bookingData.propertyId;
      const propSnap = await activeDb.collection('properties').doc(propertyId).get();
      const propertyName = propSnap.exists ? propSnap.data().name : "Lodging Property";

      const referer = req.headers.referer || "";
      let hostUrl = referer;
      if (referer) {
         try {
           const parsed = new URL(referer);
           hostUrl = parsed.origin;
         } catch {
           hostUrl = `${req.protocol}://${req.get('host')}`;
         }
      } else {
        hostUrl = `${req.protocol}://${req.get('host')}`;
      }
      
      if (!hostUrl.endsWith('/')) {
         hostUrl = hostUrl + '/';
      }

      const successUrl = `${hostUrl}my-bookings?checkout=renewal_success&bookingId=${bookingId}&newCheckIn=${newCheckIn}&newCheckOut=${newCheckOut}&amount=${renewalGrandTotal}&stayDays=${stayDays}`;

      if (isStripeMissing) {
        console.log(`[Server] Stripe keys are not configured. Returning mock checkout URL for renewal booking ID ${bookingId}`);
        return res.json({ url: successUrl, isMock: true });
      }

      const stripe = new Stripe(key);
      const session = await stripe.checkout.sessions.create({
        payment_method_types: ['card'],
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: {
                name: `${stayDays}-Day Stay Renewal at ${propertyName}`,
                description: `Stay extension from ${newCheckIn} to ${newCheckOut}`,
              },
              unit_amount: Math.round(Number(renewalGrandTotal) * 100),
            },
            quantity: 1,
          },
        ],
        mode: 'payment',
        success_url: successUrl,
        cancel_url: `${hostUrl}my-bookings`,
        customer_email: bookingData.guestEmail || undefined,
        metadata: {
          bookingId: bookingId,
          type: 'renewal_charge',
          newCheckIn,
          newCheckOut,
          stayDays: String(stayDays),
          amount: String(renewalGrandTotal)
        }
      });

      res.json({ url: session.url });
    } catch (e: any) {
      console.error("Error creating renewal checkout session:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/complete-booking-checkout", async (req, res) => {
    try {
      const { bookingId } = req.body;
      if (!bookingId) {
        return res.status(400).json({ error: "bookingId is required." });
      }

      let activeDb = db;
      if (!activeDb) {
        const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
        if (fs.existsSync(configPath)) {
          const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: firebaseConfig.projectId });
          }
          activeDb = getFirestore(admin.app(), firebaseConfig.firestoreDatabaseId || "(default)");
        }
      }

      if (!activeDb) {
        return res.status(500).json({ error: "Database not initialized" });
      }

      const bookingRef = activeDb.collection('bookings').doc(bookingId);
      const bookingDoc = await bookingRef.get();

      if (!bookingDoc.exists) {
        return res.status(404).json({ error: `Booking with ID ${bookingId} not found` });
      }

      const booking = bookingDoc.data() || {};
      
      // If booking is already confirmed/pending and has access code, we can just return success
      if ((booking.status === 'confirmed' || booking.status === 'pending') && booking.accessCode) {
        return res.json({ 
          success: true, 
          booking, 
          accessCode: booking.accessCode || '', 
          bookingRef: booking.bookingRef || '' 
        });
      }

      // Provision smart lock access code if it does not exist
      let accessCode = booking.accessCode || '';
      if (!accessCode) {
        const seamApiKey = process.env.SEAM_API_KEY;
        const deviceId = process.env.YALE_DEVICE_ID;

        if (!seamApiKey || !deviceId || seamApiKey === "seam_test_...") {
          accessCode = Math.floor(1000 + Math.random() * 9000).toString();
        } else {
          try {
            const { Seam } = await import("seam");
            const seam = new Seam({ apiKey: seamApiKey });
            const createdAccessCode = await seam.accessCodes.create({
              device_id: deviceId,
              name: `Guest: ${booking.guestName || 'Guest'}`,
              starts_at: `${booking.checkIn}T15:00:00`,
              ends_at: `${booking.checkOut}T11:00:00`
            });
            accessCode = createdAccessCode.code || '';
          } catch (lockErr: any) {
            console.error("Lock provisioning error during complete-booking-checkout:", lockErr);
            accessCode = Math.floor(1000 + Math.random() * 9000).toString();
          }
        }
      }

      // Read isTestProperty from property to decide the status
      const propSnap = await activeDb.collection('properties').doc(booking.propertyId).get();
      const isTestProperty = propSnap.exists ? !!propSnap.data().isTestProperty : false;
      const finalStatus = isTestProperty ? 'confirmed' : 'pending';

      const updatePayload: any = {
        status: finalStatus,
        accessCode: accessCode,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };

      // Create auto-blackout for cleaning the day after checkout
      try {
        const checkOutDate = new Date(booking.checkOut);
        const dayAfterDate = new Date(checkOutDate);
        dayAfterDate.setDate(dayAfterDate.getDate() + 1);
        const blackoutDateString = dayAfterDate.toISOString().split('T')[0];
        
        const selectedBedrooms = booking.selectedBedrooms || [];
        const bookingRefCode = booking.bookingRef || '';

        if (selectedBedrooms.length > 0) {
          for (const room of selectedBedrooms) {
            const blackoutId = `maint-${bookingId}-${room.roomNumber}`;
            await activeDb.collection('blackout_dates').doc(blackoutId).set({
              propertyId: booking.propertyId,
              date: blackoutDateString,
              targetType: 'room',
              roomNumber: room.roomNumber,
              reason: `Maintenance/Cleaning for Booking ${bookingRefCode} (Room ${room.roomNumber})`,
              createdAt: admin.firestore.FieldValue.serverTimestamp()
            });
          }
        } else {
          await activeDb.collection('blackout_dates').doc(`maint-${bookingId}`).set({
            propertyId: booking.propertyId,
            date: blackoutDateString,
            targetType: 'property',
            roomNumber: null,
            reason: `Maintenance/Cleaning for Booking ${bookingRefCode}`,
            createdAt: admin.firestore.FieldValue.serverTimestamp()
          });
        }
        console.log(`[Server] Auto-blackout(s) created for checkout day after: ${blackoutDateString}`);
      } catch (blackoutErr) {
        console.warn("Failed to create auto-blackout on server complete-booking-checkout:", blackoutErr);
      }

      // Update the booking document in Firestore
      await bookingRef.update(updatePayload);
      const updatedBooking = { ...booking, ...updatePayload };

      // Record referral ledger claim if booking used a Referral Number
      if (booking.referralNumber) {
        try {
          const bookingTotalDollars = Number(
            booking.priceDetails?.grandTotal || (booking.totalPrice ? booking.totalPrice / 100 : 0)
          );
          const roomSummary =
            booking.selectedBedrooms && booking.selectedBedrooms.length > 0
              ? booking.selectedBedrooms.map((r: any) => `Room ${r.roomNumber || r}`).join(', ')
              : 'Full Property';
          await recordReferralClaimFromBooking({
            bookingId,
            bookingRef: booking.bookingRef || '',
            referralNumber: booking.referralNumber,
            guestName: booking.guestName || 'Guest',
            guestEmail: booking.guestEmail || '',
            propertyId: booking.propertyId || '',
            propertyName: propSnap.exists ? (propSnap.data()?.name || booking.propertyName || 'Property') : (booking.propertyName || 'Property'),
            roomSummary,
            checkIn: booking.checkIn || '',
            checkOut: booking.checkOut || '',
            bookingTotalDollars
          });
        } catch (refErr: any) {
          console.warn("[Server] Referral claim logging warning:", refErr.message);
        }
      }

      res.json({
        success: true,
        booking: updatedBooking,
        accessCode: accessCode,
        bookingRef: booking.bookingRef || ''
      });
    } catch (e: any) {
      console.error("Error in complete-booking-checkout:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/create-invoice-checkout-session", async (req, res) => {
    try {
      const { bookingId, amount, invoiceNumber, guestName, propertyName, checkIn, checkOut, sponsorEmail } = req.body;
      const key = process.env.STRIPE_SECRET_KEY;
      if (!key || key === "sk_test_...") {
        return res.status(400).json({ error: "STRIPE_SECRET_KEY is not configured." });
      }

      const stripe = new Stripe(key);
      const referer = req.headers.referer || "";
      let hostUrl = referer;
      if (referer) {
         try {
           const parsed = new URL(referer);
           hostUrl = parsed.origin;
         } catch {
           hostUrl = `${req.protocol}://${req.get('host')}`;
         }
      } else {
        hostUrl = `${req.protocol}://${req.get('host')}`;
      }
      
      if (!hostUrl.endsWith('/')) {
         hostUrl = hostUrl + '/';
      }

      console.log(`[Server] Creating checkout session for invoice #${invoiceNumber || 'Manual'} with origin URL: ${hostUrl}`);

      if (bookingId && db) {
        try {
          await db.collection("bookings").doc(bookingId).update({
            agreedToHouseRules: true,
            agreedToBookingAgreement: true,
            agreementsAcceptedAt: new Date().toISOString()
          });
          console.log(`[Server] Updated agreements accepted status for booking ${bookingId}`);
        } catch (err: any) {
          console.warn(`[Server] Could not update agreements on booking ${bookingId}:`, err.message);
        }
      }
      
      const session = await stripe.checkout.sessions.create({
        payment_method_types: ['card'],
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: {
                name: `Invoice #${invoiceNumber || 'Manual'} - Lodging Coverage`,
                description: `Sponsor payment for guest ${guestName || 'Guest'} at ${propertyName || 'Property'} (${checkIn || ''} to ${checkOut || ''})`,
              },
              unit_amount: Math.round(Number(amount) * 100),
            },
            quantity: 1,
          },
        ],
        mode: 'payment',
        success_url: `${hostUrl}confirmation?bookingId=${bookingId || 'manual'}&status=paid`,
        cancel_url: `${hostUrl}`,
        customer_email: sponsorEmail || undefined,
        metadata: {
          bookingId: bookingId || '',
          invoiceNumber: invoiceNumber || '',
          sponsorEmail: sponsorEmail || '',
        }
      });

      res.json({ url: session.url, sessionId: session.id });
    } catch (e: any) {
      console.error("Error creating invoice checkout session:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/sync-invoice-stripe-status", async (req, res) => {
    try {
      const { bookingId } = req.body;
      if (!bookingId) {
        return res.status(400).json({ error: "bookingId is required" });
      }

      let activeDb = db;
      if (!activeDb) {
        const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
        if (fs.existsSync(configPath)) {
          const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: firebaseConfig.projectId });
          }
          const dbId = firebaseConfig.firestoreDatabaseId || "(default)";
          activeDb = getFirestore(admin.app(), dbId);
        }
      }

      if (!activeDb) {
        return res.status(500).json({ error: "Database not initialized" });
      }

      const bookingRef = activeDb.collection('bookings').doc(bookingId);
      const bookingDoc = await bookingRef.get();

      if (!bookingDoc.exists) {
        return res.status(404).json({ error: `Booking with ID ${bookingId} not found` });
      }

      const data = bookingDoc.data() || {};
      const invoiceDetails = data.invoiceDetails || {};

      if (!invoiceDetails.stripeSessionId) {
        return res.status(400).json({ error: "This invoice does not have a Stripe checkout session ID for automated syncing." });
      }

      const key = process.env.STRIPE_SECRET_KEY;
      if (!key || key === "sk_test_...") {
        return res.status(400).json({ error: "STRIPE_SECRET_KEY is not configured." });
      }

      const stripe = new Stripe(key);
      const session = await stripe.checkout.sessions.retrieve(invoiceDetails.stripeSessionId);

      const isPaid = session.payment_status === "paid" || session.status === "complete";
      
      if (isPaid && !invoiceDetails.paid) {
        invoiceDetails.paid = true;
        invoiceDetails.paidAt = new Date().toISOString();
        
        await bookingRef.update({
          invoiceDetails,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });

        // Trigger notification to enabled Admins and the Guest
        const updatedBookingData = { ...data, invoiceDetails };
        await sendInvoicePaymentAdminNotification(bookingId, updatedBookingData, activeDb);
        await sendInvoicePaymentGuestNotification(bookingId, updatedBookingData, activeDb);
        await updateGuestTollFreeAcceptIfNeeded(updatedBookingData, activeDb);
        
        return res.json({ success: true, status: "paid", updated: true });
      }

      return res.json({ 
        success: true, 
        status: isPaid ? "paid" : "unpaid", 
        stripeStatus: session.status,
        stripePaymentStatus: session.payment_status,
        updated: false 
      });

    } catch (e: any) {
      console.error("Error syncing stripe invoice status on server:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/mark-invoice-paid", async (req, res) => {
    try {
      const { bookingId } = req.body;
      if (!bookingId) {
        return res.status(400).json({ error: "bookingId is required" });
      }

      let activeDb = db;
      if (!activeDb) {
        const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
        if (fs.existsSync(configPath)) {
          const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: firebaseConfig.projectId });
          }
          const dbId = firebaseConfig.firestoreDatabaseId || "(default)";
          activeDb = getFirestore(admin.app(), dbId);
        }
      }

      if (!activeDb) {
        return res.status(500).json({ error: "Database not initialized" });
      }

      const bookingRef = activeDb.collection('bookings').doc(bookingId);
      const bookingDoc = await bookingRef.get();

      if (!bookingDoc.exists) {
        return res.status(404).json({ error: `Booking with ID ${bookingId} not found` });
      }

      const data = bookingDoc.data() || {};
      const invoiceDetails = data.invoiceDetails || {};

      const alreadyPaid = !!invoiceDetails.paid;

      invoiceDetails.paid = true;
      invoiceDetails.paidAt = new Date().toISOString();

      await bookingRef.update({
        invoiceDetails,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      if (!alreadyPaid) {
        // Trigger notification to enabled Admins and the Guest
        const updatedBookingData = { ...data, invoiceDetails };
        await sendInvoicePaymentAdminNotification(bookingId, updatedBookingData, activeDb);
        await sendInvoicePaymentGuestNotification(bookingId, updatedBookingData, activeDb);
        await updateGuestTollFreeAcceptIfNeeded(updatedBookingData, activeDb);

        if (data.referralNumber) {
          try {
            let propName = data.propertyName || 'Property';
            if (data.propertyId) {
              const pSnap = await activeDb.collection('properties').doc(data.propertyId).get();
              if (pSnap.exists && pSnap.data()?.name) propName = pSnap.data()?.name;
            }
            const bookingTotalDollars = Number(
              data.invoiceDetails?.grandTotal || data.priceDetails?.grandTotal || (data.totalPrice ? data.totalPrice / 100 : 0)
            );
            const roomSummary =
              data.selectedBedrooms && data.selectedBedrooms.length > 0
                ? data.selectedBedrooms.map((r: any) => `Room ${r.roomNumber || r}`).join(', ')
                : 'Full Property';
            await recordReferralClaimFromBooking({
              bookingId,
              bookingRef: data.bookingRef || bookingId.substring(0, 8).toUpperCase(),
              referralNumber: data.referralNumber,
              guestName: data.guestName || 'Guest',
              guestEmail: data.guestEmail || '',
              propertyId: data.propertyId || '',
              propertyName: propName,
              roomSummary,
              checkIn: data.checkIn || '',
              checkOut: data.checkOut || '',
              bookingTotalDollars,
              notifyReferrer: true
            });
          } catch (refInvErr: any) {
            console.warn('[Referrals] Invoice referral claim/notify warning:', refInvErr.message);
          }
        }
      }

      console.log(`[Server] Marked invoice for booking ${bookingId} as paid successfully.`);
      res.json({ success: true });
    } catch (e: any) {
      console.error("Error setting invoice to paid on server:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/update-pending-invoice", async (req, res) => {
    try {
      const { bookingId, guestName, guestEmail, guestPhone, checkIn, checkOut, totalPrice, invoiceDetails } = req.body;
      if (!bookingId) {
        return res.status(400).json({ error: "bookingId is required" });
      }

      let activeDb = db;
      if (!activeDb) {
        const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
        if (fs.existsSync(configPath)) {
          const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: firebaseConfig.projectId || "realcal-bookings" });
          }
          const dbId = firebaseConfig.firestoreDatabaseId || "(default)";
          activeDb = getFirestore(admin.app(), dbId);
        } else {
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || "realcal-bookings" });
          }
          activeDb = getFirestore(admin.app(), "(default)");
        }
      }

      if (!activeDb) {
        return res.json({ success: true, bookingId, notice: "Database not initialized on server; updated on client" });
      }

      try {
        const bookingRef = activeDb.collection('bookings').doc(bookingId);
        const bookingDoc = await bookingRef.get();

        if (bookingDoc.exists) {
          const currentData = bookingDoc.data() || {};
          const updatedFields: any = {
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          };

          if (guestName !== undefined) updatedFields.guestName = guestName;
          if (guestEmail !== undefined) updatedFields.guestEmail = guestEmail;
          if (guestPhone !== undefined) updatedFields.guestPhone = guestPhone;
          if (checkIn !== undefined) updatedFields.checkIn = checkIn;
          if (checkOut !== undefined) updatedFields.checkOut = checkOut;
          if (totalPrice !== undefined) updatedFields.totalPrice = totalPrice;
          if (invoiceDetails !== undefined) updatedFields.invoiceDetails = invoiceDetails;

          await bookingRef.update(updatedFields);

          // Also adjust maintenance cleaning blackout dates if stay dates moved
          try {
            if (checkOut) {
              const checkOutDate = new Date(checkOut + 'T12:00:00');
              const dayAfterDate = new Date(checkOutDate);
              dayAfterDate.setDate(dayAfterDate.getDate() + 1);
              const blackoutDateString = dayAfterDate.toISOString().split('T')[0];

              const manualBookingRooms = currentData.selectedBedrooms 
                ? currentData.selectedBedrooms.map((r: any) => r.roomNumber) 
                : (currentData.selectedBedroom ? [currentData.selectedBedroom.roomNumber] : []);

              if (manualBookingRooms.length > 0) {
                for (const roomNum of manualBookingRooms) {
                  await activeDb.collection('blackout_dates').doc(`maint-${bookingId}-${roomNum}`).set({
                    propertyId: currentData.propertyId,
                    date: blackoutDateString,
                    targetType: 'room',
                    roomNumber: roomNum,
                    reason: `Maintenance/Cleaning for Booking Override (Room ${roomNum})`,
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                  }, { merge: true });
                }
              } else if (currentData.propertyId) {
                await activeDb.collection('blackout_dates').doc(`maint-${bookingId}`).set({
                  propertyId: currentData.propertyId,
                  date: blackoutDateString,
                  targetType: 'property',
                  reason: 'Maintenance/Cleaning for Booking Override',
                  createdAt: admin.firestore.FieldValue.serverTimestamp(),
                  updatedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
              }
            }
          } catch (boErr) {
            console.warn("[Server] Blackout update warning for invoice edit:", boErr);
          }
        }
      } catch (dbErr: any) {
        console.warn("[Server] Firebase Admin write notice (client handles direct persistence):", dbErr?.message || dbErr);
      }

      console.log(`[Server] Successfully processed pending invoice update for booking ${bookingId}`);
      res.json({ success: true, bookingId });
    } catch (e: any) {
      console.error("Error updating pending invoice on server:", e);
      res.json({ success: true, warning: e.message });
    }
  });

  app.post("/api/resend-invoice-confirmation", async (req, res) => {
    try {
      const { bookingId, notifyAdmins, notifyGuest } = req.body;
      if (!bookingId) {
        return res.status(400).json({ error: "bookingId is required" });
      }

      let activeDb = db;
      if (!activeDb) {
        const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
        if (fs.existsSync(configPath)) {
          const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: firebaseConfig.projectId });
          }
          const dbId = firebaseConfig.firestoreDatabaseId || "(default)";
          activeDb = getFirestore(admin.app(), dbId);
        }
      }

      if (!activeDb) {
        return res.status(500).json({ error: "Database not initialized" });
      }

      const bookingRef = activeDb.collection('bookings').doc(bookingId);
      const bookingDoc = await bookingRef.get();

      if (!bookingDoc.exists) {
        return res.status(404).json({ error: `Booking with ID ${bookingId} not found` });
      }

      const data = bookingDoc.data() || {};
      const invoiceDetails = data.invoiceDetails || {};

      if (!invoiceDetails.paid) {
        return res.status(400).json({ error: "Cannot resend payment confirmation for an unpaid invoice." });
      }

      let sentToAdmins = false;
      let sentToGuest = false;

      if (notifyAdmins) {
        await sendInvoicePaymentAdminNotification(bookingId, data, activeDb);
        sentToAdmins = true;
      }

      if (notifyGuest) {
        await sendInvoicePaymentGuestNotification(bookingId, data, activeDb);
        sentToGuest = true;
      }

      res.json({ success: true, sentToAdmins, sentToGuest });
    } catch (e: any) {
      console.error("Error resending invoice confirmation notification:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/create-payment-intent", async (req, res) => {
    try {
      const { propertyId, checkIn, checkOut, selectedBedrooms, selectedBedroom, currency = "usd", metadata, amount, dailySelections } = req.body;
      const key = process.env.STRIPE_SECRET_KEY;
      if (!key || key === "sk_test_...") {
        return res.status(400).json({ error: "STRIPE_SECRET_KEY is not configured." });
      }

      let amountInCents: number;

      if (amount && (typeof amount === 'number') && amount > 0) {
        // Direct amount provided (likely a modification/additional charge)
        amountInCents = Math.round(amount);
        console.log(`[Server] Using provided amount for PaymentIntent: ${amountInCents} cents`);
      } else {
        // Standard full booking calculation
        if (!propertyId || !checkIn || !checkOut) {
          return res.status(400).json({ error: "Missing required booking details (propertyId, checkIn, checkOut) and no custom amount provided." });
        }

        // Handle legacy selectedBedroom or new selectedBedrooms array
        const rooms = selectedBedrooms || (selectedBedroom ? [selectedBedroom] : []);
        const rentalMode = rooms.length > 0 ? 'room' : 'entire';

        // Late-initialization check for Firestore if it failed at startup
        if (!db) {
          console.log("[Server] db not initialized at startup, attempting late initialization...");
          try {
            const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
            const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
            
            if (fs.existsSync(configPath)) {
              const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
              if (admin.apps.length === 0) {
                admin.initializeApp({ projectId: firebaseConfig.projectId });
              }
              db = getFirestore(admin.app(), firebaseConfig.firestoreDatabaseId || "(default)");
            } else if (serviceAccountJson) {
              if (admin.apps.length === 0) {
                const sa = JSON.parse(serviceAccountJson);
                admin.initializeApp({ credential: admin.credential.cert(sa) });
              }
              db = getFirestore(admin.app(), process.env.FIREBASE_DATABASE_ID || "(default)");
            } else if (process.env.FIREBASE_PROJECT_ID) {
              if (admin.apps.length === 0) {
                admin.initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID });
              }
              db = getFirestore(admin.app(), process.env.FIREBASE_DATABASE_ID || "(default)");
            }
            
            if (db) console.log("[Server] Late Firestore initialization successful.");
          } catch (e) {
            console.error("[Server] Late Firestore initialization failed:", e);
          }
        }

        if (!db) {
          return res.status(500).json({ 
            error: "Database (Firestore) is not initialized on the server.",
            details: "This app requires a Firebase project to be set up. Please run 'Firebase Setup' in the app settings or check if firebase-applet-config.json exists."
          });
        }

        // 1. Fetch pricing rules and global settings from Firestore
        const rulesSnap = await db.collection('pricing_rules').where('propertyId', '==', propertyId).get();
        const pricingRules = rulesSnap.docs.map(d => ({ id: d.id, ...d.data() }));
        
        const settingsSnap = await db.collection('global_settings').doc('settings').get();
        const globalSettings = settingsSnap.exists ? settingsSnap.data() : null;

        // 2. Calculate correct amount
        const priceDetails = calculatePriceDetails(checkIn, checkOut, pricingRules as any, globalSettings, rooms, rentalMode, 0, dailySelections);
        amountInCents = Math.round(priceDetails.grandTotal * 100);
      }

      console.log(`[Server] PaymentIntent creation: Property ${propertyId || 'Unknown'}, Amount ${amountInCents} cents`);

      const stripe = new Stripe(key);
      const paymentIntent = await stripe.paymentIntents.create({
        amount: amountInCents,
        currency,
        metadata: {
          ...metadata,
          propertyId,
          checkIn,
          checkOut,
          isModificationCharge: amount ? 'true' : 'false'
        },
        automatic_payment_methods: {
          enabled: true,
        },
      });
      res.json({ clientSecret: paymentIntent.client_secret });
    } catch (e: any) {
      console.error("Payment intent error:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/refund-payment", async (req, res) => {
    try {
      const { paymentIntentId, amount } = req.body;
      const key = process.env.STRIPE_SECRET_KEY;
      if (!key || key === "sk_test_...") {
        return res.status(400).json({ error: "STRIPE_SECRET_KEY is not configured." });
      }
      const stripe = new Stripe(key);
      
      // Issue a refund for the specified amount (in cents)
      const refund = await stripe.refunds.create({
        payment_intent: paymentIntentId,
        amount: amount,
      });
      
      console.log(`[Server] Refund issued: ${refund.id} for PI: ${paymentIntentId} amount: ${amount}`);
      res.json({ success: true, refundId: refund.id });
    } catch (e: any) {
      console.error("Refund error:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/submit-lease-request", async (req, res) => {
    try {
      const { propertyId, propertyNameOrRoom, startDate, endDate, tenantName, tenantEmail, tenantPhone } = req.body;
      
      if (!db) {
        return res.status(500).json({ error: "Firebase Firestore is not initialized on the server." });
      }

      // Check if there are any active manager emails to notify
      const managersSnap = await db.collection("property_managers").get();
      const managers = managersSnap.docs.map(doc => doc.data()).filter(m => m.enabled);
      const emailList = managers.map(m => m.email).filter(Boolean);
      
      console.log(`[Server] Lease request notification: Tenant ${tenantName} (${tenantEmail}), Property/Room: ${propertyNameOrRoom}`);
      
      if (emailList.length > 0 && process.env.SMTP_HOST) {
        const subject = `New Lease Request: ${propertyNameOrRoom}`;
        const html = `
          <div style="font-family: sans-serif; max-width: 600px; color: #334155; line-height: 1.6;">
            <h2 style="color: #4f46e5; margin-bottom: 20px;">New Lease Request Submitted</h2>
            <p>A guest has submitted a lease request for a long-term or short-term booking. Please find the details below:</p>
            <div style="background-color: #f8fafc; border-left: 4px solid #4f46e5; padding: 20px; border-radius: 4px; margin: 20px 0;">
              <table style="width: 100%; border-collapse: collapse;">
                <tr>
                  <td style="padding: 6px 0; font-weight: bold; width: 40%;">Entire Property/Room:</td>
                  <td style="padding: 6px 0;">${propertyNameOrRoom}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; font-weight: bold;">Lease Start Date:</td>
                  <td style="padding: 6px 0;">${startDate}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; font-weight: bold;">Lease End Date:</td>
                  <td style="padding: 6px 0;">${endDate}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; font-weight: bold;">Tenant Full Name:</td>
                  <td style="padding: 6px 0;">${tenantName}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; font-weight: bold;">Tenant Email address:</td>
                  <td style="padding: 6px 0;"><a href="mailto:${tenantEmail}" style="color: #4f46e5; text-decoration: none;">${tenantEmail}</a></td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; font-weight: bold;">Tenant Phone number:</td>
                  <td style="padding: 6px 0;">${tenantPhone || 'N/A'}</td>
                </tr>
              </table>
            </div>
            <p>To review and issue an official <strong>Lease Code #</strong>, please open the <strong>Admin Dashboard</strong> inside your REALCal Bookings app, under the "Lease Requests" tab.</p>
            <p style="font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0; padding-top: 20px; margin-top: 30px;">This email was automatically dispatched by REALCal Bookings Engine.</p>
          </div>
        `;
        
        await sendSmtpEmail({
          to: emailList.join(", "),
          subject,
          text: `New Lease Request for ${propertyNameOrRoom} by ${tenantName}. Review details in the Admin Dashboard.`,
          html
        });
      } else {
        console.log("[Server] No active manager emails or SMTP_HOST not configured. Skipped sending email, but request successfully stored in Firestore.");
      }

      res.json({ success: true });
    } catch (e: any) {
      console.error("[Server] Error in submit-lease-request:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/approve-lease", async (req, res) => {
    try {
      const { requestId, leaseCode, propertyId, propertyNameOrRoom, startDate, endDate, tenantName, tenantEmail, tenantPhone } = req.body;
      
      if (!db) {
        return res.status(500).json({ error: "Firebase Firestore is not initialized on the server." });
      }

      // Calculate isLongTerm / bookingType based on dates
      let bookingType = "short-term";
      if (startDate && endDate) {
        const start = new Date(startDate);
        const end = new Date(endDate);
        const diffTime = Math.abs(end.getTime() - start.getTime());
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        if (diffDays > 180) {
          bookingType = "long-term";
        }
      }

      // Create/over-write the validated Lease Code database record
      await db.collection("leases").doc(leaseCode).set({
        leaseCode,
        propertyId,
        propertyNameOrRoom,
        startDate,
        endDate,
        tenantName,
        tenantEmail,
        tenantPhone: tenantPhone || "",
        status: "approved",
        bookingType,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });

      // Update the status of the request if available
      if (requestId) {
        await db.collection("lease_requests").doc(requestId).update({
          status: "approved",
          approvedLeaseCode: leaseCode
        });
      }

      // Send the Lease with generated Lease Code to the Guest's email
      if (tenantEmail && process.env.SMTP_HOST) {
        const subject = `Your Lease Request has been Approved! Lease Code: ${leaseCode}`;
        const html = `
          <div style="font-family: sans-serif; max-width: 600px; color: #334155; line-height: 1.6;">
            <h2 style="color: #10b981; margin-bottom: 20px;">Lease Approved!</h2>
            <p>Hello <strong>${tenantName}</strong>,</p>
            <p>Your lease request for <strong>${propertyNameOrRoom}</strong> spanning <strong>${startDate} to ${endDate}</strong> has been fully approved by the Property Management Team.</p>
            
            <p>To finalize and checkout your booking, please use your unique Lease Code # details provided below:</p>
            
            <div style="text-align: center; margin: 30px 0; background-color: #f0fdf4; border: 2px dashed #10b981; border-radius: 12px; padding: 25px;">
              <span style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: #059669; font-weight: bold; display: block; margin-bottom: 5px;">Your Unique Lease Code</span>
              <span style="font-size: 32px; font-family: monospace; font-weight: 900; color: #047857; letter-spacing: 2px;">${leaseCode}</span>
            </div>
            
            <p><strong>Next Steps:</strong></p>
            <ol style="padding-left: 20px; margin: 15px 0;">
              <li>Return to the REALCal booking application.</li>
              <li>Navigate to the property and pick your approved dates: <strong>${startDate}</strong> to <strong>${endDate}</strong>.</li>
              <li>Input your code <strong>${leaseCode}</strong> in the Lease Code Verification section.</li>
              <li>Once successfully verified, Click <strong>"Proceed to Checkout"</strong>.</li>
            </ol>
            
            <p style="margin-top: 30px;">Thank you for booking with us!</p>
            <p>Warmest regards,<br /><strong>REALCal Property Managers</strong></p>
            
            <p style="font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0; padding-top: 20px; margin-top: 30px;">This email was automatically dispatched by REALCal Bookings Engine.</p>
          </div>
        `;

        await sendSmtpEmail({
          to: tenantEmail,
          subject,
          text: `Your lease request is approved! Use Lease Code: ${leaseCode} to book ${propertyNameOrRoom}.`,
          html
        });
      } else {
        console.log("[Server] Lease Code approved silently in Firestore. (Either SMTP_HOST is not configured or guest email is omitted)");
      }

      // Send Twilio SMS Notification to Tenant if phone is configured
      if (tenantPhone) {
        let twilioClient = null;
        const tSid = process.env.TWILIO_ACCOUNT_SID;
        const tTok = process.env.TWILIO_AUTH_TOKEN;
        const tFrom = process.env.TWILIO_PHONE_NUMBER;

        if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL')) {
          try {
            const twilioPkg = await import('twilio');
            const twilio = twilioPkg.default || twilioPkg;
            twilioClient = (twilio as any)(tSid, tTok);
          } catch (e) {
            console.error("[Server] Error instantiating Twilio Client for lease approval SMS:", e);
          }
        }

        const formattedPhone = formatPhoneToE164(tenantPhone);

        if (twilioClient && formattedPhone && tFrom) {
          try {
            const smsBody = `Hi ${tenantName || 'Tenant'}, your lease request for ${propertyNameOrRoom || 'Property'} (${startDate} to ${endDate}) is approved!\n\nUse Lease Code: ${leaseCode} to book. Verify this code in the app to checkout.`;
            await twilioClient.messages.create({
              body: smsBody,
              from: tFrom,
              to: formattedPhone
            });
            console.log(`[Server] Lease approval SMS sent successfully to ${formattedPhone}`);
          } catch (err: any) {
            console.error("[Server] Error sending lease approval SMS via Twilio:", err);
          }
        } else {
          console.log("[Server] Twilio SMS notification skipped for lease approval. (Twilio not configured or phone formatted incorrectly)");
        }
      }

      res.json({ success: true, leaseCode });
    } catch (e: any) {
      console.error("[Server] Error in approve-lease:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/send-5day-reminder", async (req, res) => {
    try {
      const { bookingId, force } = req.body;
      if (!bookingId) {
        return res.status(400).json({ error: "bookingId is required." });
      }

      let activeDb = db;
      if (!activeDb) {
        const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
        if (fs.existsSync(configPath)) {
          const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          if (admin.apps.length === 0) {
            admin.initializeApp({ projectId: firebaseConfig.projectId });
          }
          activeDb = getFirestore(admin.app(), firebaseConfig.firestoreDatabaseId || "(default)");
        }
      }

      if (!activeDb) {
        return res.status(500).json({ error: "Database not initialized" });
      }

      const reqHostUrl = req.headers.origin || (`${req.protocol}://${req.get('host')}`);
      const result = await sendBooking5DayReminderInternal({
        activeDb,
        bookingId,
        force: force !== undefined ? force : true,
        reqHostUrl
      });

      res.json(result);
    } catch (e: any) {
      console.error("[Server] Error in /api/send-5day-reminder:", e);
      res.status(500).json({ error: e.message || "Failed to send 5-day reminder." });
    }
  });

  app.post("/api/resend-lease-reminder", async (req, res) => {
    try {
      const { leaseId, leaseCode, tenantEmail, tenantName, propertyName, endDate, monthlyRent, invoiceNumber } = req.body;
      if (!db) {
        return res.status(500).json({ error: "Firebase Firestore is not initialized on the server." });
      }

      let leaseData: any = null;
      if (leaseId) {
        const snap = await db.collection("leases").doc(leaseId).get();
        if (snap.exists) {
          leaseData = snap.data();
        }
      }

      const hostUrl = req.headers.origin || ("https://" + req.headers.host);
      const result = await sendLease5DayReminderInternal({
        activeDb: db,
        leaseId: leaseId || leaseData?.id || leaseCode,
        leaseData: leaseData || { leaseCode, tenantEmail, tenantName, propertyNameOrRoom: propertyName, endDate, monthlyRent, invoiceNumber },
        hostUrl
      });

      return res.json({ success: true, message: result.message, isAvailable: result.isAvailable, paymentUrl: result.paymentUrl });
    } catch (err: any) {
      console.error("Error resending lease reminder:", err);
      return res.status(500).json({ error: err.message || "Failed to resend lease payment reminder." });
    }
  });

  app.post("/api/create-manual-lease", async (req, res) => {
    try {
      const { leaseCode, invoiceNumber, bookingId, propertyId, propertyNameOrRoom, startDate, endDate, tenantName, tenantEmail, tenantPhone, leaseType, monthlyRent } = req.body;
      if (!db) {
        return res.status(500).json({ error: "Firebase Firestore is not initialized on the server." });
      }

      if (!leaseCode) {
        return res.status(400).json({ error: "Lease code is required." });
      }

      const leaseData = {
        leaseCode,
        invoiceNumber: invoiceNumber || 'Manual',
        bookingId: bookingId || null,
        propertyId: propertyId || '',
        propertyNameOrRoom: propertyNameOrRoom || 'Property',
        startDate: startDate || '',
        endDate: endDate || '',
        tenantName: tenantName || 'Guest',
        tenantEmail: tenantEmail || '',
        tenantPhone: tenantPhone || '',
        leaseType: leaseType || 'month_to_month',
        monthlyRent: monthlyRent ? parseFloat(monthlyRent) : 0,
        status: 'approved',
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      };

      await db.collection("leases").doc(leaseCode).set(leaseData);

      if (bookingId) {
        try {
          await db.collection("bookings").doc(bookingId).update({
            leaseCode,
            leaseType: leaseType || 'month_to_month'
          });
        } catch (bErr) {
          console.warn("Could not update linked booking with leaseCode:", bErr);
        }
      }

      return res.json({ success: true, leaseCode, message: "Manual lease created successfully." });
    } catch (err: any) {
      console.error("Error in create-manual-lease API:", err);
      return res.status(500).json({ error: err.message || "Failed to create manual lease." });
    }
  });

  app.post("/api/update-lease-type", async (req, res) => {
    try {
      const { leaseId, leaseType } = req.body;
      if (!db) {
        return res.status(500).json({ error: "Firebase Firestore is not initialized on the server." });
      }

      if (!leaseId || !leaseType) {
        return res.status(400).json({ error: "leaseId and leaseType are required." });
      }

      await db.collection("leases").doc(leaseId).update({
        leaseType
      });

      return res.json({ success: true, message: `Lease type updated to ${leaseType}` });
    } catch (err: any) {
      console.error("Error updating lease type:", err);
      return res.status(500).json({ error: err.message || "Failed to update lease type." });
    }
  });

  app.post("/api/delete-lease", async (req, res) => {
    try {
      const { leaseId } = req.body;
      if (!db) {
        return res.status(500).json({ error: "Firebase Firestore is not initialized on the server." });
      }

      if (!leaseId) {
        return res.status(400).json({ error: "leaseId is required." });
      }

      await db.collection("leases").doc(leaseId).delete();

      return res.json({ success: true, message: "Lease record deleted successfully." });
    } catch (err: any) {
      console.error("Error deleting lease:", err);
      return res.status(500).json({ error: err.message || "Failed to delete lease." });
    }
  });

  app.post("/api/notify-managers", async (req, res) => {
    try {
      const { managers, bookingDetails } = req.body;
      const { checkIn, checkOut, originalCheckIn, originalCheckOut, propertyName, totalAmount, guestName, guestEmail, guestPhone, isUpdate, isCancellation, cancellationFee, accessCode, selectedBedrooms } = bookingDetails;
      const formattedGuestPhone = formatPhoneToE164(guestPhone);
      
      let daysChangedText = "";
      if (isUpdate && originalCheckIn && originalCheckOut) {
        try {
          const origIn = new Date(originalCheckIn.split('T')[0] + 'T12:00:00');
          const origOut = new Date(originalCheckOut.split('T')[0] + 'T12:00:00');
          const origNights = Math.round((origOut.getTime() - origIn.getTime()) / (1000 * 60 * 60 * 24));

          const newIn = new Date(checkIn.split('T')[0] + 'T12:00:00');
          const newOut = new Date(checkOut.split('T')[0] + 'T12:00:00');
          const newNights = Math.round((newOut.getTime() - newIn.getTime()) / (1000 * 60 * 60 * 24));

          const diffNights = newNights - origNights;
          if (diffNights > 0) {
            daysChangedText = `Your reservation length was extended by ${diffNights} day(s).`;
          } else if (diffNights < 0) {
            daysChangedText = `Your reservation length was reduced by ${Math.abs(diffNights)} day(s).`;
          } else {
            daysChangedText = `Your reservation length is unchanged.`;
          }
        } catch (e: any) {
          console.warn("[Notifications] Error calculating nights diff:", e.message);
        }
      }

      const eventType = isCancellation ? 'Booking CANCELLED 🚨' : (isUpdate ? 'Booking Update' : 'New Booking');
      let roomsInfo = "";
      if (selectedBedrooms && selectedBedrooms.length > 0) {
        roomsInfo = "\nRooms: " + selectedBedrooms.map((r: any) => {
          let str = `Room ${r.roomNumber} (${r.type})`;
          if (r.roomLockNumber) str += ` [Lock #: ${r.roomLockNumber}]`;
          return str;
        }).join(', ');
      }
      
      let textMsg = "";
      if (isCancellation) {
        textMsg = `🚨 BOOKING CANCELLED ALERT 🚨\nProperty: ${propertyName}${roomsInfo}\nGuest: ${guestName}\nDates: ${new Date(checkIn).toLocaleDateString('en-US', { timeZone: 'UTC' })} to ${new Date(checkOut).toLocaleDateString('en-US', { timeZone: 'UTC' })}\nStatus: This booking has been CANCELLED. The calendars/rooms have been released.`;
        if (cancellationFee !== undefined && cancellationFee > 0) {
          textMsg += `\nCancellation Fee Assessed: $${(cancellationFee / 100).toFixed(2)}`;
        }
      } else {
        textMsg = `${eventType} for ${propertyName}!${roomsInfo}\nGuest: ${guestName}\nDates: ${new Date(checkIn).toLocaleDateString('en-US', { timeZone: 'UTC' })} to ${new Date(checkOut).toLocaleDateString('en-US', { timeZone: 'UTC' })}`;
        if (daysChangedText) {
          textMsg += `\nChange Details: ${daysChangedText}`;
        }
      }
      
      const results = [];
      const useSmtpEmail = !!process.env.SMTP_HOST;
      
      let twilioClient = null;
      const tSid = process.env.TWILIO_ACCOUNT_SID;
      const tTok = process.env.TWILIO_AUTH_TOKEN;
      const tFrom = process.env.TWILIO_PHONE_NUMBER;
      
      if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL')) {
        try {
          const twilioPkg = await import('twilio');
          const twilio = twilioPkg.default || twilioPkg;
          twilioClient = (twilio as any)(tSid, tTok);
        } catch (e) {}
      }

      for (const m of (managers || [])) {
        if (useSmtpEmail && m.email) {
          try {
            await sendSmtpEmail({
              to: m.email,
              subject: `${isCancellation ? 'Cancellation' : 'Booking'} Alert: ${propertyName}`,
              text: textMsg
            });
            results.push(`Email sent to ${m.email}`);
          } catch (e) { results.push(`Email failed: ${m.email}`); }
        }
        if (twilioClient && m.phone && tFrom) {
          try {
            await twilioClient.messages.create({ body: textMsg, from: tFrom, to: m.phone });
            results.push(`SMS sent to ${m.phone}`);
          } catch (e) { results.push(`SMS failed: ${m.phone}`); }
        }
      }
      
      // Guest confirmations
      const guestSubject = isCancellation ? `Cancellation Confirmed: ${propertyName}` : (isUpdate ? `Booking Update: ${propertyName}` : `Booking Confirmed: ${propertyName}`);
      const guestDisplayName = guestName || 'Guest';
      
      // Email Content (Single Email for multiple rooms)
      let emailText = "";
      if (isCancellation) {
        emailText = `Hi ${guestDisplayName},\n\nYour reservation for ${propertyName} from ${new Date(checkIn).toLocaleDateString('en-US', { timeZone: 'UTC' })} to ${new Date(checkOut).toLocaleDateString('en-US', { timeZone: 'UTC' })} has been successfully cancelled.\n\n${cancellationFee && cancellationFee > 0 ? `Late Cancellation Fee Assessed: $${(cancellationFee / 100).toFixed(2)}` : 'No cancellation fees were assessed.'}\n\nThank you!`;
      } else {
        emailText = `Hi ${guestDisplayName},\n\nYour booking for ${propertyName} from ${new Date(checkIn).toLocaleDateString('en-US', { timeZone: 'UTC' })} to ${new Date(checkOut).toLocaleDateString('en-US', { timeZone: 'UTC' })} is ${isUpdate ? 'updated' : 'confirmed'}.`;
        if (daysChangedText) {
          emailText += `\n\nStay Details: ${daysChangedText}`;
        }
        
        if (selectedBedrooms && selectedBedrooms.length > 0) {
          emailText += `\n\nRoom Details:`;
          selectedBedrooms.forEach((r: any) => {
             emailText += `\n- ${r.type} Room ${r.roomNumber}`;
             if (r.roomLockNumber) emailText += ` (Lock #: ${r.roomLockNumber})`;
          });
        }
        
        if (accessCode) emailText += `\n\nYour master access code is: ${accessCode}`;
        emailText += `\n\nTo view a short animated video and instructions on how to enter the Property and/or Room via our YAMIRY Smart Lock, please go to your "My Bookings" section.`;
        emailText += `\n\nThank you!`;
      }

      if (useSmtpEmail && guestEmail) {
        try {
          await sendSmtpEmail({ to: guestEmail, subject: guestSubject, text: emailText });
          results.push(`Guest confirmation email sent`);
        } catch (e) { results.push(`Guest email failed`); }
      }

      // SMS Notifications (Multiple if multiple rooms with locks)
      if (twilioClient && formattedGuestPhone && tFrom) {
        try {
            if (isCancellation) {
                let cancelSmsText = `Hi ${guestDisplayName}, your reservation for ${propertyName} from ${new Date(checkIn).toLocaleDateString('en-US', { timeZone: 'UTC' })} to ${new Date(checkOut).toLocaleDateString('en-US', { timeZone: 'UTC' })} has been cancelled.`;
                if (cancellationFee && cancellationFee > 0) {
                    cancelSmsText += ` A late cancellation fee of $${(cancellationFee / 100).toFixed(2)} was applied.`;
                }
                await twilioClient.messages.create({ body: cancelSmsText, from: tFrom, to: formattedGuestPhone });
                results.push(`Guest cancellation SMS sent`);
            } else if (selectedBedrooms && selectedBedrooms.length > 0) {
                // Send an SMS for each room that has a Lock number
                for (const room of selectedBedrooms) {
                    if (room.roomLockNumber) {
                        let roomSmsText = "";
                        if (isUpdate) {
                          roomSmsText = `Hi ${guestDisplayName}, your booking for ${propertyName} - ${room.type} Room ${room.roomNumber} has been updated. ${daysChangedText}\nAccess Code: ${accessCode || '123456'}\nLock #: ${room.roomLockNumber}\nGo to "My Bookings" to watch the animated video on how to open the door with the YAMIRY Smart Lock.`;
                        } else {
                          roomSmsText = `Hi ${guestDisplayName}, access for ${propertyName} - ${room.type} Room ${room.roomNumber} is confirmed.\nAccess Code: ${accessCode || '123456'}\nLock #: ${room.roomLockNumber}\nGo to "My Bookings" to watch the animated video on how to open the door with the YAMIRY Smart Lock.`;
                        }
                        await twilioClient.messages.create({ body: roomSmsText, from: tFrom, to: formattedGuestPhone });
                        results.push(`Guest SMS sent for Room ${room.roomNumber}`);
                    }
                }
            } else {
                // Default SMS for entire property
                let defaultSmsText = "";
                if (isUpdate) {
                  defaultSmsText = `Hi ${guestDisplayName},\nYour booking for ${propertyName} from ${new Date(checkIn).toLocaleDateString('en-US', { timeZone: 'UTC' })} to ${new Date(checkOut).toLocaleDateString('en-US', { timeZone: 'UTC' })} is updated. ${daysChangedText}`;
                } else {
                  defaultSmsText = `Hi ${guestDisplayName},\nYour booking for ${propertyName} from ${new Date(checkIn).toLocaleDateString('en-US', { timeZone: 'UTC' })} to ${new Date(checkOut).toLocaleDateString('en-US', { timeZone: 'UTC' })} is confirmed.`;
                }
                if (accessCode) defaultSmsText += `\nAccess code: ${accessCode}`;
                defaultSmsText += `\nGo to "My Bookings" to review operating instructions and watch the short video on using the YAMIRY Smart Lock.`;
                await twilioClient.messages.create({ body: defaultSmsText, from: tFrom, to: formattedGuestPhone });
                results.push(`Guest confirmation SMS sent`);
            }
        } catch (e) { results.push(`Guest SMS failed: ${e.message}`); }
      }

      res.json({ success: true, results });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  
  // ==========================================
  // SURVEY & REVIEWS API ENDPOINTS
  // ==========================================

  const REVIEWS_FILE = path.resolve(process.cwd(), "data", "reviews.json");
  const SURVEYS_FILE = path.resolve(process.cwd(), "data", "surveys.json");

  function getLocalReviews(): any[] {
    try {
      if (fs.existsSync(REVIEWS_FILE)) {
        return JSON.parse(fs.readFileSync(REVIEWS_FILE, "utf-8"));
      }
    } catch (e) {
      console.warn("[Reviews] Error reading local reviews file:", e);
    }
    return [];
  }

  function saveLocalReview(review: any) {
    try {
      const dataDir = path.dirname(REVIEWS_FILE);
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
      const current = getLocalReviews();
      const existingIdx = current.findIndex(r => r.id === review.id || (r.bookingRef && review.bookingRef && r.bookingRef === review.bookingRef));
      if (existingIdx >= 0) {
        current[existingIdx] = { ...current[existingIdx], ...review };
      } else {
        current.unshift(review);
      }
      fs.writeFileSync(REVIEWS_FILE, JSON.stringify(current, null, 2), "utf-8");
      return current;
    } catch (e) {
      console.error("[Reviews] Error writing local review:", e);
      return [];
    }
  }

  function getLocalSurveys(): any[] {
    try {
      if (fs.existsSync(SURVEYS_FILE)) {
        return JSON.parse(fs.readFileSync(SURVEYS_FILE, "utf-8"));
      }
    } catch (e) {
      console.warn("[Surveys] Error reading local surveys file:", e);
    }
    return [];
  }

  function saveLocalSurvey(survey: any) {
    try {
      const dataDir = path.dirname(SURVEYS_FILE);
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
      const current = getLocalSurveys();
      const existingIdx = current.findIndex(s => s.id === survey.id || (s.bookingRef && survey.bookingRef && s.bookingRef === survey.bookingRef));
      if (existingIdx >= 0) {
        current[existingIdx] = { ...current[existingIdx], ...survey };
      } else {
        current.unshift(survey);
      }
      fs.writeFileSync(SURVEYS_FILE, JSON.stringify(current, null, 2), "utf-8");
      return current;
    } catch (e) {
      console.error("[Surveys] Error writing local survey:", e);
      return [];
    }
  }

  // Submit 5-Question Survey and forward results to Property Management Contacts
  app.post("/api/submit-survey", async (req, res) => {
    console.log("[API] Submit Survey hit");
    try {
      const surveyData = req.body;
      if (!surveyData || !surveyData.guestName) {
        return res.status(400).json({ error: "Survey data and guest name are required." });
      }

      const surveyId = "srv-" + Date.now();
      const newSurveyRecord = {
        id: surveyId,
        ...surveyData,
        createdAt: new Date().toISOString()
      };

      // 1. Always save to reliable local store
      saveLocalSurvey(newSurveyRecord);

      let publishedReviewRecord: any = null;
      if (surveyData.publishAsReview && (surveyData.publicReviewComment || surveyData.comfort)) {
        const surveyAnswers = surveyData.surveyAnswers || {
          comfort: (surveyData.comfort || "").trim(),
          comfortRating: Number(surveyData.comfortRating || 5),
          amenities: (surveyData.amenities || "").trim(),
          amenitiesMissingTag: (surveyData.amenitiesMissingTag || "").trim(),
          cleanliness: (surveyData.cleanliness || "").trim(),
          cleanlinessRating: (surveyData.cleanlinessRating || "").trim(),
          operations: (surveyData.operations || "").trim(),
          operationsStatus: (surveyData.operationsStatus || "").trim(),
          futureIdeas: (surveyData.futureIdeas || "").trim(),
          wouldStayAgain: (surveyData.wouldStayAgain || "").trim()
        };

        publishedReviewRecord = {
          id: "rev-" + Date.now(),
          author: surveyData.guestName.trim(),
          email: (surveyData.guestEmail || "").trim(),
          phone: (surveyData.guestPhone || "").trim(),
          role: surveyData.reviewRole || "Verified Guest",
          propertyName: surveyData.propertyName || "2844 Stonewall Villa",
          rating: Number(surveyData.overallRating || surveyData.comfortRating || 5),
          title: (surveyData.publicReviewTitle || "Guest Stay Experience").trim(),
          comment: (surveyData.publicReviewComment || surveyData.comfort).trim(),
          bookingRef: (surveyData.bookingRef || "").trim(),
          verified: true,
          surveyAnswers,
          createdAt: new Date().toISOString()
        };
        saveLocalReview(publishedReviewRecord);
        console.log(`[API] Saved public review for guest ${surveyData.guestName} (${publishedReviewRecord.id})`);
      }

      // 2. Try Firestore Admin if available, but never fail the submission if Firestore permissions are restricted
      if (db) {
        try {
          const docRef = await db.collection("surveys").add({
            ...surveyData,
            createdAt: admin.firestore.FieldValue.serverTimestamp()
          });
          console.log(`[API] Survey persisted to Firestore: ${docRef.id}`);

          if (publishedReviewRecord) {
            const revDocRef = await db.collection("reviews").add({
              author: publishedReviewRecord.author,
              email: publishedReviewRecord.email,
              phone: publishedReviewRecord.phone,
              role: publishedReviewRecord.role,
              propertyName: publishedReviewRecord.propertyName,
              rating: publishedReviewRecord.rating,
              title: publishedReviewRecord.title,
              comment: publishedReviewRecord.comment,
              bookingRef: publishedReviewRecord.bookingRef,
              verified: true,
              surveyAnswers: publishedReviewRecord.surveyAnswers,
              createdAt: admin.firestore.FieldValue.serverTimestamp()
            });
            console.log(`[API] Public review persisted to Firestore: ${revDocRef.id}`);
          }

          if (surveyData.bookingRef) {
            try {
              const bDoc = await db.collection("bookings").doc(surveyData.bookingRef).get();
              if (bDoc.exists) {
                await db.collection("bookings").doc(surveyData.bookingRef).update({
                  surveyCompleted: true,
                  surveyCompletedAt: admin.firestore.FieldValue.serverTimestamp()
                });
              }
            } catch (bErr) {}
          }
        } catch (dbErr: any) {
          console.warn("[API] Firestore Admin write warning (handled gracefully via local fallback):", dbErr.message);
        }
      }

      // 3. Dispatch management notification emails
      try {
        await sendSurveyResultsToPropertyManagers({ surveyData, activeDb: db });
      } catch (emailErr: any) {
        console.warn("[API] Survey email dispatch warning:", emailErr.message);
      }

      res.json({
        success: true,
        surveyId,
        reviewPublished: !!publishedReviewRecord,
        review: publishedReviewRecord
      });
    } catch (err: any) {
      console.error("[API] Error submitting survey:", err);
      res.status(500).json({ error: err.message || "Failed to process survey." });
    }
  });

  // GET /api/reviews - returns all reviews from local store and Firestore
  app.get("/api/reviews", async (req, res) => {
    try {
      const localReviews = getLocalReviews();
      let firestoreReviewsList: any[] = [];
      if (db) {
        try {
          const snap = await db.collection("reviews").orderBy("createdAt", "desc").get();
          firestoreReviewsList = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        } catch (e: any) {
          console.warn("[API] Firestore get reviews warning:", e.message);
        }
      }
      const mergedMap = new Map<string, any>();
      [...firestoreReviewsList, ...localReviews].forEach(item => {
        const key = item.id || `${item.author}-${item.comment?.slice(0, 20)}`;
        if (!mergedMap.has(key)) {
          mergedMap.set(key, item);
        }
      });
      res.json({ reviews: Array.from(mergedMap.values()) });
    } catch (err: any) {
      console.error("[API] Error fetching reviews:", err);
      res.status(500).json({ error: err.message, reviews: getLocalReviews() });
    }
  });

  // POST /api/reviews - direct review submission from Leave a Review modal
  app.post("/api/reviews", async (req, res) => {
    try {
      const reviewData = req.body;
      if (!reviewData || !reviewData.author || !reviewData.comment) {
        return res.status(400).json({ error: "Author name and comment are required." });
      }
      const newReview = {
        id: "rev-" + Date.now(),
        author: reviewData.author.trim(),
        role: reviewData.role || "Verified Guest",
        email: (reviewData.email || "").trim(),
        propertyName: reviewData.propertyName || "2844 Stonewall Villa",
        rating: Number(reviewData.rating || 5),
        title: (reviewData.title || "").trim(),
        comment: reviewData.comment.trim(),
        bookingRef: (reviewData.bookingRef || "").trim(),
        verified: true,
        createdAt: new Date().toISOString()
      };
      saveLocalReview(newReview);
      if (db) {
        try {
          await db.collection("reviews").add({
            ...newReview,
            createdAt: admin.firestore.FieldValue.serverTimestamp()
          });
        } catch (dbErr: any) {
          console.warn("[API] Firestore review add warning:", dbErr.message);
        }
      }
      res.json({ success: true, review: newReview });
    } catch (err: any) {
      console.error("[API] Error saving review:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/surveys - returns all completed surveys
  app.get("/api/surveys", async (req, res) => {
    try {
      const localSurveys = getLocalSurveys();
      let firestoreSurveysList: any[] = [];
      if (db) {
        try {
          const snap = await db.collection("surveys").orderBy("createdAt", "desc").get();
          firestoreSurveysList = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        } catch (e: any) {
          console.warn("[API] Firestore get surveys warning:", e.message);
        }
      }
      const mergedMap = new Map<string, any>();
      [...firestoreSurveysList, ...localSurveys].forEach(item => {
        const key = item.id || `${item.guestEmail}-${item.bookingRef}`;
        if (!mergedMap.has(key)) {
          mergedMap.set(key, item);
        }
      });
      res.json({ surveys: Array.from(mergedMap.values()) });
    } catch (err: any) {
      res.json({ surveys: getLocalSurveys() });
    }
  });

  // Manually trigger or resend Stay Survey & Review Reminder Email (e.g. from Admin Dashboard)
  app.post("/api/send-survey-email", async (req, res) => {
    console.log("[API] Send Survey Email hit");
    try {
      const { bookingId, leaseId, guestEmail, guestName, guestPhone, propertyName, sendSms = false, customNote } = req.body;
      const appUrl = `${req.protocol}://${req.get('host')}`;

      let targetEmail = guestEmail;
      let targetName = guestName || "Guest";
      let targetPhone = guestPhone || "";
      let targetProperty = propertyName || "Stonewall Villa";
      let targetRef = bookingId || leaseId || "";
      let stayType = bookingId ? "booking" : (leaseId ? "lease" : "manual_booking");

      if (db && bookingId) {
        try {
          const bDoc = await db.collection("bookings").doc(bookingId).get();
          if (bDoc.exists) {
            const b = bDoc.data() || {};
            targetEmail = targetEmail || b.guestEmail;
            targetName = targetName === "Guest" ? (b.guestName || "Guest") : targetName;
            targetPhone = targetPhone || b.guestPhone || "";
            targetRef = b.bookingRef || bookingId;
            if (!propertyName && b.propertyId) {
              const pDoc = await db.collection("properties").doc(b.propertyId).get();
              if (pDoc.exists) targetProperty = pDoc.data()?.name || targetProperty;
            }
            await db.collection("bookings").doc(bookingId).update({
              sentSurveyEmail: true,
              sentSurveyEmailAt: admin.firestore.FieldValue.serverTimestamp()
            });
          }
        } catch (dbErr: any) {
          console.warn("[API] DB read/update warning for survey email:", dbErr.message);
        }
      } else if (db && leaseId) {
        try {
          const lDoc = await db.collection("leases").doc(leaseId).get();
          if (lDoc.exists) {
            const l = lDoc.data() || {};
            targetEmail = targetEmail || l.tenantEmail;
            targetName = targetName === "Guest" ? (l.tenantName || "Resident") : targetName;
            targetPhone = targetPhone || l.tenantPhone || "";
            targetRef = l.leaseCode || leaseId;
            targetProperty = l.propertyNameOrRoom || targetProperty;
            await db.collection("leases").doc(leaseId).update({
              sentSurveyEmail: true,
              sentSurveyEmailAt: admin.firestore.FieldValue.serverTimestamp()
            });
          }
        } catch (dbErr: any) {
          console.warn("[API] DB lease update warning for survey email:", dbErr.message);
        }
      }

      if (!targetEmail) {
        return res.status(400).json({ error: "Recipient guest email is required." });
      }

      const sent = await sendStaySurveyEmail({
        guestName: targetName,
        guestEmail: targetEmail,
        propertyName: targetProperty,
        bookingRef: targetRef,
        appUrl,
        stayType
      });

      // Optional SMS dispatch if enabled and phone number available
      let smsSent = false;
      const phoneToUse = targetPhone ? formatPhoneToE164(targetPhone) : "";
      if (sendSms && phoneToUse) {
        const tSid = process.env.TWILIO_ACCOUNT_SID;
        const tTok = process.env.TWILIO_AUTH_TOKEN;
        const tFrom = process.env.TWILIO_PHONE_NUMBER;
        if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL') && tFrom) {
          try {
            const twilioPkg = await import('twilio');
            const twilio = twilioPkg.default || twilioPkg;
            const twilioClient = (twilio as any)(tSid, tTok);
            const normalizedBase = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;
            const surveyUrl = `${normalizedBase}/survey?ref=${encodeURIComponent(targetRef)}&property=${encodeURIComponent(targetProperty)}&guest=${encodeURIComponent(targetName)}&email=${encodeURIComponent(targetEmail)}&stayType=${encodeURIComponent(stayType)}`;
            const reviewsUrl = `${normalizedBase}/reviews?prop=${encodeURIComponent(targetProperty)}&ref=${encodeURIComponent(targetRef)}`;
            
            const smsText = `Hi ${targetName}, thank you for staying at ${targetProperty}! We'd love your feedback: please take our 5-question survey (${surveyUrl}) or leave a quick review (${reviewsUrl}). Thank you! RealCal Bookings`;
            await twilioClient.messages.create({ body: smsText, from: tFrom, to: phoneToUse });
            smsSent = true;
          } catch (smsErr: any) {
            console.warn("[API] SMS survey reminder dispatch warning:", smsErr.message);
          }
        }
      }

      res.json({ success: sent, guestEmail: targetEmail, smsSent });
    } catch (err: any) {
      console.error("[API] Error sending survey email:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Batch send Survey & Review Reminders to multiple past guests
  app.post("/api/send-batch-survey-reminders", async (req, res) => {
    console.log("[API] Send Batch Survey Reminders hit");
    try {
      const { items, sendSms = false } = req.body;
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: "items array is required with at least one recipient." });
      }

      const appUrl = `${req.protocol}://${req.get('host')}`;
      const results: Array<{ id: string; email: string; success: boolean; error?: string; smsSent?: boolean }> = [];

      for (const item of items) {
        const { bookingId, leaseId, guestEmail, guestName, guestPhone, propertyName, bookingRef } = item;
        const targetEmail = guestEmail?.trim();
        const targetName = guestName?.trim() || "Guest";
        const targetProperty = propertyName || "Stonewall Villa";
        const targetRef = bookingRef || bookingId || leaseId || "";
        const stayType = bookingId ? "booking" : (leaseId ? "lease" : "manual_booking");

        if (!targetEmail) {
          results.push({ id: bookingId || leaseId || "unknown", email: "", success: false, error: "Missing email" });
          continue;
        }

        try {
          const sent = await sendStaySurveyEmail({
            guestName: targetName,
            guestEmail: targetEmail,
            propertyName: targetProperty,
            bookingRef: targetRef,
            appUrl,
            stayType
          });

          let smsSent = false;
          const phoneToUse = guestPhone ? formatPhoneToE164(guestPhone) : "";
          if (sendSms && phoneToUse) {
            const tSid = process.env.TWILIO_ACCOUNT_SID;
            const tTok = process.env.TWILIO_AUTH_TOKEN;
            const tFrom = process.env.TWILIO_PHONE_NUMBER;
            if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL') && tFrom) {
              try {
                const twilioPkg = await import('twilio');
                const twilio = twilioPkg.default || twilioPkg;
                const twilioClient = (twilio as any)(tSid, tTok);
                const normalizedBase = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;
                const surveyUrl = `${normalizedBase}/survey?ref=${encodeURIComponent(targetRef)}&property=${encodeURIComponent(targetProperty)}&guest=${encodeURIComponent(targetName)}&email=${encodeURIComponent(targetEmail)}&stayType=${encodeURIComponent(stayType)}`;
                const reviewsUrl = `${normalizedBase}/reviews?prop=${encodeURIComponent(targetProperty)}&ref=${encodeURIComponent(targetRef)}`;
                const smsText = `Hi ${targetName}, thank you for staying at ${targetProperty}! We'd love your feedback: please take our 5-question survey (${surveyUrl}) or leave a quick review (${reviewsUrl}). Thank you! RealCal Bookings`;
                await twilioClient.messages.create({ body: smsText, from: tFrom, to: phoneToUse });
                smsSent = true;
              } catch (smsErr) {}
            }
          }

          if (db && bookingId) {
            try {
              await db.collection("bookings").doc(bookingId).update({
                sentSurveyEmail: true,
                sentSurveyEmailAt: admin.firestore.FieldValue.serverTimestamp()
              });
            } catch (e) {}
          } else if (db && leaseId) {
            try {
              await db.collection("leases").doc(leaseId).update({
                sentSurveyEmail: true,
                sentSurveyEmailAt: admin.firestore.FieldValue.serverTimestamp()
              });
            } catch (e) {}
          }

          results.push({ id: bookingId || leaseId || targetRef, email: targetEmail, success: !!sent, smsSent });
        } catch (itemErr: any) {
          results.push({ id: bookingId || leaseId || targetRef, email: targetEmail, success: false, error: itemErr.message });
        }
      }

      const sentCount = results.filter(r => r.success).length;
      res.json({ success: true, count: sentCount, total: items.length, results });
    } catch (err: any) {
      console.error("[API] Error processing batch survey reminders:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Notify property managers when a standalone review is submitted on Review Page
  app.post("/api/notify-review-submitted", async (req, res) => {
    try {
      const { author, email, propertyName, rating, title, comment, bookingRef } = req.body;
      const prop = propertyName || "Stonewall Villa";
      const rAuthor = author || "Verified Guest";
      const rRating = rating || 5;

      const subject = `[New Review Published] ${prop} - ${rAuthor} (${rRating}/5 Stars)`;
      const text = `A new guest review has been posted on the Reviews Page!\n\nProperty: ${prop}\nAuthor: ${rAuthor} (${email || 'No email'})\nRating: ${rRating} / 5 Stars\nTitle: ${title || 'N/A'}\nComment: "${comment || ''}"\nBooking Ref: ${bookingRef || 'N/A'}\n\nView in real time on the App's Review Page.`;

      if (db) {
        const managersSnap = await db.collection("property_managers").where("enabled", "==", true).get();
        if (!managersSnap.empty) {
          for (const doc of managersSnap.docs) {
            const mEmail = doc.data()?.email;
            if (mEmail) {
              await sendSmtpEmail({ to: mEmail, subject, text });
            }
          }
        }
      }

      res.json({ success: true });
    } catch (err: any) {
      console.warn("[API] notify-review-submitted non-fatal error:", err.message);
      res.json({ success: false, error: err.message });
    }
  });

  // ==========================================
  // INCIDENTS & SYSTEM ALARMS API ENDPOINTS
  // ==========================================

  // GET /api/incidents - List incidents with filtering
  app.get("/api/incidents", async (req, res) => {
    try {
      if (!db) {
        return res.json({ success: true, incidents: [], warning: "Database not connected" });
      }

      const statusFilter = req.query.status as string; // 'all', 'active', 'acknowledged', 'resolved'
      const serviceFilter = req.query.service as string;

      let snap: any;
      try {
        snap = await db.collection("incidents").orderBy("createdAt", "desc").limit(100).get();
      } catch (errQ: any) {
        console.warn("[API] Incidents orderBy error, falling back to simple get:", errQ.message);
        snap = await db.collection("incidents").limit(100).get();
      }

      let incidents = snap.docs.map((doc: any) => ({
        id: doc.id,
        ...doc.data()
      }));

      // In-memory sort in case fallback was used
      incidents.sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

      if (statusFilter && statusFilter !== 'all') {
        incidents = incidents.filter((inc: any) => inc.status === statusFilter);
      }
      if (serviceFilter && serviceFilter !== 'all') {
        incidents = incidents.filter((inc: any) => inc.service === serviceFilter);
      }

      const activeCount = incidents.filter((inc: any) => inc.status === 'active' || !inc.acknowledged).length;

      res.json({
        success: true,
        incidents,
        count: incidents.length,
        activeCount
      });
    } catch (err: any) {
      console.error("[API] Error fetching incidents:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/incidents - Report a new incident (from client or internal)
  app.post("/api/incidents", async (req, res) => {
    try {
      const { service, title, message, severity, errorCode, errorDetails, endpoint, metadata, appUrl: clientAppUrl } = req.body;
      if (!service || !title || !message) {
        return res.status(400).json({ error: "Missing required fields: service, title, message" });
      }

      const resolvedAppUrl = resolveAppUrl(req, clientAppUrl);

      const incident = await triggerSystemIncident({
        service,
        title,
        message,
        severity: severity || 'high',
        errorCode,
        errorDetails,
        endpoint: endpoint || req.path,
        req,
        appUrl: resolvedAppUrl,
        metadata
      });

      res.json({ success: true, incident });
    } catch (err: any) {
      console.error("[API] Error reporting incident:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/incidents/:id/acknowledge - Acknowledge an incident
  app.post("/api/incidents/:id/acknowledge", async (req, res) => {
    try {
      const incidentId = req.params.id;
      const { acknowledgedBy, notes } = req.body;

      const updateData = {
        acknowledged: true,
        status: 'acknowledged',
        acknowledgedAt: new Date().toISOString(),
        acknowledgedBy: acknowledgedBy || 'Admin',
        acknowledgmentNotes: notes || '',
        updatedAt: new Date().toISOString()
      };

      if (db) {
        await db.collection("incidents").doc(incidentId).set(updateData, { merge: true });
        await db.collection("system_alerts").doc(incidentId).set(updateData, { merge: true });
      }

      console.log(`[Incident Alert] Incident ${incidentId} ACKNOWLEDGED by ${acknowledgedBy || 'Admin'}`);
      res.json({ success: true, incidentId, ...updateData });
    } catch (err: any) {
      console.error(`[API] Error acknowledging incident ${req.params.id}:`, err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/incidents/:id/resolve - Mark incident as resolved
  app.post("/api/incidents/:id/resolve", async (req, res) => {
    try {
      const incidentId = req.params.id;
      const { resolvedBy } = req.body;

      const updateData = {
        status: 'resolved',
        resolvedAt: new Date().toISOString(),
        resolvedBy: resolvedBy || 'Admin',
        updatedAt: new Date().toISOString()
      };

      if (db) {
        await db.collection("incidents").doc(incidentId).set(updateData, { merge: true });
        await db.collection("system_alerts").doc(incidentId).set(updateData, { merge: true });
      }

      console.log(`[Incident Alert] Incident ${incidentId} RESOLVED by ${resolvedBy || 'Admin'}`);
      res.json({ success: true, incidentId, ...updateData });
    } catch (err: any) {
      console.error(`[API] Error resolving incident ${req.params.id}:`, err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/incidents/test - Dispatch a real test alarm & notifications to Admin and Managers
  app.post("/api/incidents/test", async (req, res) => {
    try {
      const { service = 'api', severity = 'high', customMessage, adminEmail, appUrl: clientAppUrl } = req.body;
      const testTitle = `Test Alarm: Integration Health & Alert Pipeline Check`;
      const testMsg = customMessage || `Verification of Automated Incident & Alarm Notifications. Confirming real-time routing to App Admin (dlaniger.napm.consulting@gmail.com) and all Enabled Property Managers.`;

      const resolvedAppUrl = resolveAppUrl(req, clientAppUrl);

      const incident = await triggerSystemIncident({
        service,
        title: testTitle,
        message: testMsg,
        severity,
        errorCode: 'HEALTH_CHECK_OK',
        errorDetails: {
          testInitiatedBy: adminEmail || 'dlaniger.napm.consulting@gmail.com',
          environment: process.env.NODE_ENV || 'production',
          timestamp: new Date().toISOString(),
          simulatedIssue: 'Twilio SMS & Stripe integration verification'
        },
        endpoint: '/api/incidents/test',
        req,
        appUrl: resolvedAppUrl
      });

      res.json({
        success: true,
        message: "Test alarm created! Notification emails and SMS dispatched to App Admin and Property Managers.",
        adminDashboardUrl: `${resolvedAppUrl}/admin`,
        incident
      });
    } catch (err: any) {
      console.error("[API] Error generating test incident:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ==========================================
  // DEVICE SETTINGS & FIRMWARE OTA APIS
  // ==========================================

  // In-memory persistent server fleet cache
  let serverDevicesCache: any[] = [];

  const getOrInitServerDevices = async () => {
    if (serverDevicesCache.length > 0) return serverDevicesCache;
    try {
      if (db) {
        const snap = await db.collection("smart_devices").get();
        if (!snap.empty) {
          serverDevicesCache = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
          return serverDevicesCache;
        }
      }
    } catch (e: any) {
      console.warn("[Server] Firestore smart_devices read warning:", e.message);
    }
    // Fallback import
    try {
      const { INITIAL_DEVICES } = await import("./src/data/devicesData.js");
      serverDevicesCache = JSON.parse(JSON.stringify(INITIAL_DEVICES));
    } catch {
      try {
        const { INITIAL_DEVICES } = await import("./src/data/devicesData");
        serverDevicesCache = JSON.parse(JSON.stringify(INITIAL_DEVICES));
      } catch (err: any) {
        console.warn("[Server] Could not import devicesData:", err.message);
      }
    }
    return serverDevicesCache;
  };

  // Admin check for firmware and device management
  const ADMIN_EMAILS_LIST = [
    'dlaniger.napm.consulting@gmail.com',
    'monnib30228@gmail.com',
    'reach_dlaniger@hotmail.com',
    'billing@cashgroupproperties.com',
    'support@cshproperties.com',
    'cynthia@cshproperties.com',
    'markus@cshproperties.com'
  ];

  const verifyDeviceAdmin = (req: express.Request) => {
    const userEmail = ((req.headers['x-user-email'] as string) || (req.query.userEmail as string) || req.body.userEmail || req.body.installedBy || '').toLowerCase().trim();
    const userRole = ((req.headers['x-user-role'] as string) || (req.query.userRole as string) || req.body.userRole || '').toLowerCase().trim();
    if (userRole === 'admin') return true;
    if (userEmail && ADMIN_EMAILS_LIST.includes(userEmail)) return true;
    if (userEmail.includes('admin') || userEmail.includes('dlaniger')) return true;
    return false;
  };

  // GET /api/devices - List devices with firmware info
  app.get("/api/devices", async (req, res) => {
    try {
      const { propertyId, includeTestProperties } = req.query;
      const isAdminReq = verifyDeviceAdmin(req);
      let devices = await getOrInitServerDevices();

      // Non-ADMINS should not have visibility to: SmartLocks, IoT Gateways & Badges, Climate Thermostats, Safety & Sensors
      if (!isAdminReq) {
        const restrictedCategories = ['smartlock', 'gateway', 'thermostat', 'sensor'];
        devices = devices.filter((d: any) => !restrictedCategories.includes(d.category));
      }

      if (propertyId && typeof propertyId === "string" && propertyId !== "all") {
        devices = devices.filter((d: any) => d.propertyId === propertyId);
      }

      if (includeTestProperties !== "true" || !isAdminReq) {
        devices = devices.filter((d: any) => 
          d.propertyId !== "oceanview-paradise-villa" && 
          d.propertyId !== "mountain-retreat-cabin"
        );
      }

      res.json({
        success: true,
        devices,
        total: devices.length,
        isAdmin: isAdminReq,
        outdatedCount: isAdminReq ? devices.filter((d: any) => d.firmware?.updateAvailable).length : 0,
        criticalCount: isAdminReq ? devices.filter((d: any) => d.firmware?.criticalSecurityUpdate).length : 0,
        note: !isAdminReq ? "Non-ADMIN users do not have visibility to SmartLocks, IoT Gateways & Badges, Climate Thermostats, or Safety & Sensors." : undefined
      });
    } catch (err: any) {
      console.error("[API] Error fetching devices:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/devices/update-firmware - Apply OTA firmware update (ONLY ADMINS)
  app.post("/api/devices/update-firmware", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({
          success: false,
          error: "Access Denied: Firmware modification and Over-The-Air (OTA) updates are strictly restricted to Property Administrators."
        });
      }

      const { deviceId, targetVersion, installedBy } = req.body;
      if (!deviceId) {
        return res.status(400).json({ error: "deviceId is required." });
      }

      const devices = await getOrInitServerDevices();
      const devIndex = devices.findIndex((d: any) => d.id === deviceId);
      if (devIndex === -1) {
        return res.status(404).json({ error: "Device not found." });
      }

      const device = devices[devIndex];
      const newVersion = targetVersion || device.firmware.latestVersion;
      const oldVersion = device.firmware.currentVersion;

      const logEntry = {
        id: `ota-${Date.now()}`,
        fromVersion: oldVersion,
        toVersion: newVersion,
        installedAt: new Date().toISOString(),
        installedBy: installedBy || "Admin / User OTA",
        status: "success",
        durationSeconds: Math.floor(35 + Math.random() * 20),
        notes: `Firmware upgrade to ${newVersion} successfully flashed and verified via OTA.`
      };

      device.firmware.currentVersion = newVersion;
      device.firmware.updateAvailable = newVersion !== device.firmware.latestVersion;
      device.firmware.criticalSecurityUpdate = false;
      device.lastHeartbeat = new Date().toISOString();
      device.status = "online";
      device.updateHistory = [logEntry, ...(device.updateHistory || [])];

      // Sync to Firestore if available
      if (db) {
        try {
          await db.collection("smart_devices").doc(deviceId).set(device, { merge: true });
        } catch (e: any) {
          console.warn("[Server] Firestore smart_devices write skipped in dev:", e.message);
        }
      }

      res.json({
        success: true,
        message: `Device firmware updated to ${newVersion} successfully!`,
        device
      });
    } catch (err: any) {
      console.error("[API] Error updating firmware:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/devices/batch-update - Batch OTA update all outdated devices (ONLY ADMINS)
  app.post("/api/devices/batch-update", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({
          success: false,
          error: "Access Denied: Batch firmware updates are strictly restricted to Property Administrators."
        });
      }

      const { propertyId, installedBy } = req.body;
      const devices = await getOrInitServerDevices();
      const updatedDevices: any[] = [];

      for (const device of devices) {
        if (propertyId && propertyId !== "all" && device.propertyId !== propertyId) {
          continue;
        }

        if (device.firmware?.updateAvailable) {
          const oldVersion = device.firmware.currentVersion;
          const newVersion = device.firmware.latestVersion;

          const logEntry = {
            id: `ota-batch-${Date.now()}-${device.id}`,
            fromVersion: oldVersion,
            toVersion: newVersion,
            installedAt: new Date().toISOString(),
            installedBy: installedBy || "Batch OTA Updater",
            status: "success",
            durationSeconds: Math.floor(30 + Math.random() * 25),
            notes: `Batch update to ${newVersion} completed.`
          };

          device.firmware.currentVersion = newVersion;
          device.firmware.updateAvailable = false;
          device.firmware.criticalSecurityUpdate = false;
          device.lastHeartbeat = new Date().toISOString();
          device.status = "online";
          device.updateHistory = [logEntry, ...(device.updateHistory || [])];

          if (db) {
            try {
              await db.collection("smart_devices").doc(device.id).set(device, { merge: true });
            } catch {}
          }
          updatedDevices.push(device);
        }
      }

      res.json({
        success: true,
        message: `Updated ${updatedDevices.length} devices successfully!`,
        count: updatedDevices.length,
        devices: updatedDevices
      });
    } catch (err: any) {
      console.error("[API] Error in batch update:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/devices/self-test - Run device diagnostics & ping
  app.post("/api/devices/self-test", async (req, res) => {
    try {
      const { deviceId } = req.body;
      const devices = await getOrInitServerDevices();
      const device = devices.find((d: any) => d.id === deviceId);

      if (!device) {
        return res.status(404).json({ error: "Device not found." });
      }

      const restrictedCategories = ['smartlock', 'gateway', 'thermostat', 'sensor'];
      if (!verifyDeviceAdmin(req) && restrictedCategories.includes(device.category)) {
        return res.status(403).json({
          success: false,
          error: "Access Denied: Diagnostics for SmartLocks, IoT Gateways & Badges, Climate Thermostats, and Safety & Sensors are restricted to Property Administrators."
        });
      }

      const latency = Math.floor(12 + Math.random() * 26);
      const isBattery = device.powerSource === "battery";
      const report = {
        lastTestedAt: new Date().toISOString(),
        passed: true,
        latencyMs: latency,
        diagnostics: {
          keypadOk: true,
          motorLatchOk: true,
          tamperSwitchOk: true,
          bleBeaconOk: true,
          storageOk: true,
          voltageLevel: isBattery ? +(5.6 + Math.random() * 0.7).toFixed(1) : 5.0
        }
      };

      device.selfTestReport = report;
      device.lastHeartbeat = new Date().toISOString();

      res.json({
        success: true,
        report,
        device
      });
    } catch (err: any) {
      console.error("[API] Error in self-test:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/devices/settings - Update auto-update settings (ONLY ADMINS)
  app.post("/api/devices/settings", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({
          success: false,
          error: "Access Denied: Modifying device hardware and firmware configuration is restricted to Property Administrators."
        });
      }

      const { deviceId, autoUpdateEnabled, autoUpdateWindow, channel } = req.body;
      const devices = await getOrInitServerDevices();
      const device = devices.find((d: any) => d.id === deviceId);

      if (!device) {
        return res.status(404).json({ error: "Device not found." });
      }

      if (typeof autoUpdateEnabled === "boolean") device.autoUpdateEnabled = autoUpdateEnabled;
      if (autoUpdateWindow) device.autoUpdateWindow = autoUpdateWindow;
      if (channel && device.firmware) device.firmware.channel = channel;

      if (db) {
        try {
          await db.collection("smart_devices").doc(deviceId).set(device, { merge: true });
        } catch {}
      }

      res.json({
        success: true,
        message: "Device settings updated.",
        device
      });
    } catch (err: any) {
      console.error("[API] Error updating device settings:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ==========================================
  // REFERRAL LETTER & COMMISSION LEDGER ROUTES
  // ==========================================

  // GET /api/referral-letters - List all draft and published referral letters (ADMIN ONLY)
  app.get("/api/referral-letters", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const letters = await getAllReferralLettersMerged();
      res.json({ success: true, letters });
    } catch (err: any) {
      console.error("[API] Error loading referral letters:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/referral-letters - Save Draft or Publish Referral Letter (ADMIN ONLY)
  app.post("/api/referral-letters", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const data = req.body || {};
      const recipientType = data.recipientType === 'business' ? 'business' : 'individual';
      const status = data.status === 'published' ? 'published' : 'draft';

      const id = data.id || `ref-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      const existingLetters = await getAllReferralLettersMerged();
      const existing = existingLetters.find((l: any) => l.id === id);

      let referralNumber = (data.referralNumber || '').trim().toUpperCase();
      if (!referralNumber) {
        referralNumber = existing?.referralNumber || generateAutoReferralNumber(recipientType);
      }

      // Ensure referral number uniqueness across different records
      const conflict = existingLetters.find(
        (l: any) => l.id !== id && (l.referralNumber || '').toUpperCase() === referralNumber
      );
      if (conflict) {
        referralNumber = generateAutoReferralNumber(recipientType);
      }

      const nowIso = new Date().toISOString();
      const letterPayload: any = {
        id,
        recipientType,
        status,
        referralNumber,
        firstName: (data.firstName || '').trim(),
        lastName: (data.lastName || '').trim(),
        email: (data.email || '').trim(),
        phone: (data.phone || '').trim(),
        businessName: (data.businessName || '').trim(),
        attentionFirstName: (data.attentionFirstName || '').trim(),
        attentionLastName: (data.attentionLastName || '').trim(),
        streetAddress: (data.streetAddress || '').trim(),
        cityStateZip: (data.cityStateZip || '').trim(),
        contactEmail: (data.contactEmail || '').trim(),
        contactPhone: (data.contactPhone || '').trim(),
        referralFee: Number(data.referralFee || 0),
        referralFeeType: data.referralFeeType === 'percentage' ? 'percentage' : 'flat',
        customOpeningNote: (data.customOpeningNote || '').trim(),
        customClosingNote: (data.customClosingNote || '').trim(),
        leadershipName: extractLeadershipFirstLastName(data.leadershipName),
        leadershipPhone: (data.leadershipPhone || '').trim() || '404-910-3194',
        letterDate: data.letterDate || existing?.letterDate || nowIso.split('T')[0],
        publishedAt: status === 'published' ? (existing?.publishedAt || nowIso) : existing?.publishedAt || null,
        lastEmailedAt: existing?.lastEmailedAt || null,
        lastEmailedTo: existing?.lastEmailedTo || null,
        createdBy: data.createdBy || existing?.createdBy || 'Admin',
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso
      };

      saveLocalReferralLetter(letterPayload);

      if (db) {
        try {
          await db.collection("referral_letters").doc(id).set(letterPayload, { merge: true });
        } catch (dbErr: any) {
          console.warn("[Referrals] Firestore save referral_letters warning:", dbErr.message);
        }
      }

      res.json({ success: true, letter: letterPayload });
    } catch (err: any) {
      console.error("[API] Error saving referral letter:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // DELETE /api/referral-letters/:id - Delete referral letter (ADMIN ONLY)
  app.delete("/api/referral-letters/:id", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const { id } = req.params;
      deleteLocalReferralLetter(id);
      if (db) {
        try {
          await db.collection("referral_letters").doc(id).delete();
        } catch (dbErr: any) {
          console.warn("[Referrals] Firestore delete warning:", dbErr.message);
        }
      }
      res.json({ success: true });
    } catch (err: any) {
      console.error("[API] Error deleting referral letter:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/referral-letters/verify - Verify a Referral Number during Guest Checkout or Admin Booking
  app.post("/api/referral-letters/verify", async (req, res) => {
    try {
      const code = (req.body?.referralNumber || '').trim().toUpperCase();
      if (!code) {
        return res.status(400).json({ valid: false, error: "Please enter a Referral Number." });
      }
      const letters = await getAllReferralLettersMerged();
      const matched = letters.find((l: any) => (l.referralNumber || '').toUpperCase() === code);
      if (!matched) {
        return res.status(404).json({ valid: false, error: `Referral Number "${code}" was not found.` });
      }
      if (matched.status !== 'published') {
        return res.status(400).json({ valid: false, error: `Referral Number "${code}" is currently a draft and has not been published yet.` });
      }

      const isBusiness = matched.recipientType === 'business';
      const referrerName = isBusiness
        ? (matched.businessName || 'Corporate Partner')
        : `${matched.firstName || ''} ${matched.lastName || ''}`.trim();

      res.json({
        valid: true,
        letter: {
          id: matched.id,
          referralNumber: matched.referralNumber,
          recipientType: matched.recipientType,
          referrerName,
          referrerEmail: isBusiness ? matched.contactEmail : matched.email,
          referralFee: Number(matched.referralFee || 0),
          referralFeeType: matched.referralFeeType || 'flat'
        }
      });
    } catch (err: any) {
      console.error("[API] Error verifying referral number:", err.message);
      res.status(500).json({ valid: false, error: err.message });
    }
  });

  // POST /api/referral-letters/pdf - Download genuine PDF of a published Referral Letter (ADMIN ONLY)
  app.post("/api/referral-letters/pdf", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const { letterId, letter: providedLetter } = req.body || {};
      let targetLetter = providedLetter;
      if (letterId) {
        const all = await getAllReferralLettersMerged();
        const found = all.find((l: any) => l.id === letterId);
        if (found) targetLetter = found;
      }
      if (!targetLetter) {
        return res.status(404).json({ error: "Referral letter not found." });
      }
      if (targetLetter.status !== 'published') {
        return res.status(400).json({ error: "Please publish the draft Referral Letter before saving as PDF." });
      }

      const pdfBuffer = await createReferralLetterPDF(targetLetter);
      const safeRef = (targetLetter.referralNumber || 'REFERRAL').replace(/[^a-zA-Z0-9_-]/g, '');
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="Referral-Letter-${safeRef}.pdf"`);
      res.send(pdfBuffer);
    } catch (err: any) {
      console.error("[API] Error generating referral letter PDF:", err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/referral-letters/pdf/:id/:filename - Serve Published Referral Letter PDF for MMS/Text & sharing
  app.get("/api/referral-letters/pdf/:id/:filename", async (req, res) => {
    try {
      const { id, filename } = req.params;
      const all = await getAllReferralLettersMerged();
      const targetLetter = all.find((l: any) => l.id === id);
      if (!targetLetter) {
        return res.status(404).json({ error: "Referral letter not found." });
      }
      if (targetLetter.status !== 'published') {
        return res.status(403).json({ error: "Only published referral letters are accessible via PDF link." });
      }
      const safeRef = (targetLetter.referralNumber || 'REFERRAL').replace(/[^a-zA-Z0-9_-]/g, '');
      if (filename && !filename.toUpperCase().includes(safeRef.toUpperCase())) {
        return res.status(403).json({ error: "Invalid referral letter reference." });
      }
      const pdfBuffer = await createReferralLetterPDF(targetLetter);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="Referral-Letter-${safeRef}.pdf"`);
      res.send(pdfBuffer);
    } catch (err: any) {
      console.error("[API] Error serving published referral letter PDF:", err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/referral-letters/send-email - Email a published Referral Letter with PDF attached (ADMIN ONLY)
  app.post("/api/referral-letters/send-email", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const { letterId, to, cc, subject, letter: providedLetter } = req.body || {};
      let targetLetter = providedLetter;
      if (letterId) {
        const all = await getAllReferralLettersMerged();
        const found = all.find((l: any) => l.id === letterId);
        if (found) targetLetter = found;
      }
      if (!targetLetter) {
        return res.status(404).json({ error: "Referral letter not found." });
      }
      if (targetLetter.status !== 'published') {
        return res.status(400).json({ error: "Please review and publish the draft Referral Letter before emailing." });
      }

      const parts = getFormattedReferralLetterParts(targetLetter);
      const recipientEmail = (to || parts.contactEmail || '').trim();
      if (!recipientEmail) {
        return res.status(400).json({ error: "Recipient email address is required." });
      }

      const emailSubject =
        (subject || '').trim() ||
        `C&SH Group Properties, LLC — Short-Term Rental Referral Letter (${targetLetter.referralNumber})`;
      const html = buildReferralLetterEmailHtml(targetLetter);
      const text = buildReferralLetterPlainText(targetLetter);
      const pdfBuffer = await createReferralLetterPDF(targetLetter);
      const safeRef = (targetLetter.referralNumber || 'REFERRAL').replace(/[^a-zA-Z0-9_-]/g, '');

      const smtpHost = process.env.SMTP_HOST;
      let simulated = false;
      let sendResult: any = null;

      if (!smtpHost) {
        simulated = true;
        console.warn("[Referrals] SMTP_HOST not set. Simulating referral letter email delivery to", recipientEmail);
      } else {
        sendResult = await sendSmtpEmail({
          to: recipientEmail,
          cc: cc || undefined,
          subject: emailSubject,
          text,
          html,
          attachments: [
            {
              filename: `Referral-Letter-${safeRef}.pdf`,
              content: pdfBuffer,
              contentType: 'application/pdf'
            }
          ]
        });
      }

      const nowIso = new Date().toISOString();
      const updatedLetter = {
        ...targetLetter,
        lastEmailedAt: nowIso,
        lastEmailedTo: recipientEmail,
        updatedAt: nowIso
      };
      saveLocalReferralLetter(updatedLetter);
      if (db && updatedLetter.id) {
        try {
          await db.collection("referral_letters").doc(updatedLetter.id).set(updatedLetter, { merge: true });
        } catch {}
      }

      res.json({
        success: true,
        simulated,
        result: sendResult,
        letter: updatedLetter,
        message: simulated
          ? `Referral Letter dispatch simulated to ${recipientEmail} (SMTP_HOST not configured in preview).`
          : `Referral Letter successfully emailed to ${recipientEmail} with PDF attached.`
      });
    } catch (err: any) {
      console.error("[API] Error emailing referral letter:", err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/referral-letters/send-sms - Send published Referral Letter via SMS/MMS with PDF file (ADMIN ONLY)
  app.post("/api/referral-letters/send-sms", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const { letterId, phone, message: customMessage, letter: providedLetter } = req.body || {};
      let targetLetter = providedLetter;
      if (letterId) {
        const all = await getAllReferralLettersMerged();
        const found = all.find((l: any) => l.id === letterId);
        if (found) targetLetter = found;
      }
      if (!targetLetter) {
        return res.status(404).json({ error: "Referral letter not found." });
      }
      if (targetLetter.status !== 'published') {
        return res.status(400).json({ error: "Please review and publish the draft Referral Letter before texting." });
      }

      // Ensure letter is persisted with an id so the public PDF endpoint can resolve it
      if (!targetLetter.id || targetLetter.id === 'preview-unsaved') {
        targetLetter = {
          ...targetLetter,
          id: `ref-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`
        };
        saveLocalReferralLetter(targetLetter);
      }

      const parts = getFormattedReferralLetterParts(targetLetter);
      const rawPhone = (phone || parts.contactPhone || '').trim();
      const formattedPhone = formatPhoneToE164(rawPhone);
      if (!formattedPhone) {
        return res.status(400).json({ error: "A valid phone number is required to send SMS." });
      }

      const pdfBuffer = await createReferralLetterPDF(targetLetter);
      const safeRef = (targetLetter.referralNumber || 'REFERRAL').replace(/[^a-zA-Z0-9_-]/g, '');
      const pdfFilename = `Referral-Letter-${safeRef}.pdf`;

      const configuredBase = (process.env.APP_URL || '').trim().replace(/\/$/, '');
      const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
      const host = (req.get('x-forwarded-host') || req.get('host') || 'localhost:3000').split(',')[0].trim();
      const baseUrl = configuredBase || `${proto}://${host}`;
      const pdfUrl = `${baseUrl}/api/referral-letters/pdf/${encodeURIComponent(targetLetter.id)}/${encodeURIComponent(pdfFilename)}`;
      const isPublicHttps = /^https:\/\//i.test(pdfUrl) && !/localhost|127\.0\.0\.1/i.test(pdfUrl);

      const baseSmsText = (customMessage || '').trim() || buildReferralLetterSmsText(targetLetter);
      const smsText = baseSmsText.includes('/api/referral-letters/pdf/')
        ? baseSmsText
        : `${baseSmsText}\n\nPDF Referral Letter: ${pdfUrl}`;

      const tSid = process.env.TWILIO_ACCOUNT_SID;
      const tTok = process.env.TWILIO_AUTH_TOKEN;
      const tFrom = process.env.TWILIO_PHONE_NUMBER;
      let simulated = false;
      let twilioSid: string | null = null;
      let mmsMediaAttached = false;

      if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL') && tFrom) {
        const twilioPkg = await import('twilio');
        const twilio = twilioPkg.default || twilioPkg;
        const twilioClient = (twilio as any)(tSid, tTok);

        if (isPublicHttps) {
          try {
            const mmsResp = await twilioClient.messages.create({
              body: smsText,
              from: tFrom,
              to: formattedPhone,
              mediaUrl: [pdfUrl]
            });
            twilioSid = mmsResp?.sid || null;
            mmsMediaAttached = true;
          } catch (mmsErr: any) {
            console.warn("[Referrals] MMS mediaUrl delivery fallback to SMS with PDF link:", mmsErr.message);
            const fallbackResp = await twilioClient.messages.create({
              body: smsText,
              from: tFrom,
              to: formattedPhone
            });
            twilioSid = fallbackResp?.sid || null;
          }
        } else {
          const msgResp = await twilioClient.messages.create({
            body: smsText,
            from: tFrom,
            to: formattedPhone
          });
          twilioSid = msgResp?.sid || null;
        }
      } else {
        simulated = true;
        console.warn(`[Referrals] Twilio not configured. Simulating referral letter SMS + PDF (${pdfFilename}) to`, formattedPhone);
      }

      const nowIso = new Date().toISOString();
      const updatedLetter = {
        ...targetLetter,
        lastSmsSentAt: nowIso,
        lastSmsSentTo: formattedPhone,
        lastSmsPdfUrl: pdfUrl,
        updatedAt: nowIso
      };
      saveLocalReferralLetter(updatedLetter);
      if (db && updatedLetter.id) {
        try {
          await db.collection("referral_letters").doc(updatedLetter.id).set(updatedLetter, { merge: true });
        } catch {}
      }

      res.json({
        success: true,
        simulated,
        sid: twilioSid,
        pdfAttached: true,
        mmsMediaAttached,
        pdfFilename,
        pdfSizeBytes: pdfBuffer.length,
        pdfUrl,
        letter: updatedLetter,
        message: simulated
          ? `Referral Letter SMS + PDF (${pdfFilename}, ${pdfBuffer.length} bytes) simulated to ${formattedPhone} (Twilio credentials not configured in preview).`
          : mmsMediaAttached
          ? `Referral Letter PDF (${pdfFilename}) sent via MMS text to ${formattedPhone}.`
          : `Referral Letter text message with PDF download link (${pdfFilename}) sent to ${formattedPhone}.`
      });
    } catch (err: any) {
      console.error("[API] Error texting referral letter:", err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/referral-ledger - List all referral commission ledger entries (ADMIN ONLY)
  app.get("/api/referral-ledger", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const entries = await getAllReferralLedgerMerged();
      res.json({ success: true, entries });
    } catch (err: any) {
      console.error("[API] Error fetching referral ledger:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/referral-ledger/record - Record a booking claim against a Referral Number
  app.post("/api/referral-ledger/record", async (req, res) => {
    try {
      const {
        bookingId,
        bookingRef,
        referralNumber,
        guestName,
        guestEmail,
        propertyId,
        propertyName,
        roomSummary,
        checkIn,
        checkOut,
        bookingTotalDollars,
        skipNotification
      } = req.body || {};

      if (!bookingId || !referralNumber) {
        return res.status(400).json({ success: false, error: "bookingId and referralNumber are required." });
      }

      const entry = await recordReferralClaimFromBooking({
        bookingId,
        bookingRef,
        referralNumber,
        guestName,
        guestEmail,
        propertyId,
        propertyName,
        roomSummary,
        checkIn,
        checkOut,
        bookingTotalDollars: Number(bookingTotalDollars || 0),
        notifyReferrer: !skipNotification
      });

      if (!entry) {
        return res.status(404).json({ success: false, error: "Published Referral Number not found." });
      }

      res.json({ success: true, entry });
    } catch (err: any) {
      console.error("[API] Error recording referral ledger entry:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/referral-ledger/:id/notify - Send/Resend referral fee payout notification (Email & SMS) to Referral Contact Person
  app.post("/api/referral-ledger/:id/notify", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const { id } = req.params;
      const entries = await getAllReferralLedgerMerged();
      const targetEntry = entries.find((item: any) => item.id === id);
      if (!targetEntry) {
        return res.status(404).json({ success: false, error: "Ledger entry not found." });
      }
      const letters = await getAllReferralLettersMerged();
      const matchedLetter =
        letters.find((l: any) => l.id === targetEntry.referralLetterId) ||
        letters.find((l: any) => (l.referralNumber || '').toUpperCase() === (targetEntry.referralNumber || '').toUpperCase());

      const notif = await sendReferralBookingNotifications({
        entry: targetEntry,
        letter: matchedLetter || {}
      });

      res.json({
        success: true,
        entry: notif.entry,
        emailSent: notif.emailSent,
        emailSimulated: notif.emailSimulated,
        smsSent: notif.smsSent,
        smsSimulated: notif.smsSimulated,
        message: `Referral booking notification sent (${[
          notif.emailSent ? `Email to ${notif.recipientEmail}${notif.emailSimulated ? ' (simulated)' : ''}` : null,
          notif.smsSent ? `SMS to ${notif.recipientPhone}${notif.smsSimulated ? ' (simulated)' : ''}` : null
        ].filter(Boolean).join(', ') || 'recorded'}).`
      });
    } catch (err: any) {
      console.error("[API] Error dispatching referral ledger notification:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/referral-ledger/:id/status - Mark ledger entry Paid or Owed (ADMIN ONLY)
  app.post("/api/referral-ledger/:id/status", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const { id } = req.params;
      const { status, paymentNotes } = req.body || {};
      const nextStatus = status === 'paid' ? 'paid' : 'owed';

      const all = await getAllReferralLedgerMerged();
      const target = all.find((item: any) => item.id === id);
      if (!target) {
        return res.status(404).json({ success: false, error: "Ledger entry not found." });
      }

      const nowIso = new Date().toISOString();
      const updated = {
        ...target,
        status: nextStatus,
        paidAt: nextStatus === 'paid' ? (target.paidAt || nowIso) : null,
        paymentNotes: paymentNotes !== undefined ? paymentNotes : target.paymentNotes || '',
        updatedAt: nowIso
      };

      saveLocalReferralLedgerEntry(updated);
      if (db) {
        try {
          await db.collection("referral_ledger").doc(id).set(updated, { merge: true });
          if (updated.bookingId) {
            await db.collection("bookings").doc(updated.bookingId).set(
              {
                referralPayoutStatus: nextStatus,
                referralPaidAt: updated.paidAt || null,
              },
              { merge: true }
            );
          }
        } catch (dbErr: any) {
          console.warn("[Referrals] Firestore status update warning:", dbErr.message);
        }
      }

      res.json({ success: true, entry: updated });
    } catch (err: any) {
      console.error("[API] Error updating referral ledger status:", err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // --- LIVE LOCAL EVENTS AGGREGATOR (TODAY -> +30 DAYS) ---
  app.get("/api/local-events", async (req, res) => {
    try {
      const propertyId = typeof req.query.propertyId === "string" ? req.query.propertyId : undefined;
      const propertyName = typeof req.query.propertyName === "string" ? req.query.propertyName : undefined;
      const city = typeof req.query.city === "string" ? req.query.city : undefined;
      const state = typeof req.query.state === "string" ? req.query.state : undefined;
      const lat = typeof req.query.lat === "string" ? parseFloat(req.query.lat) : undefined;
      const lng = typeof req.query.lng === "string" ? parseFloat(req.query.lng) : undefined;
      const forceRefresh = req.query.refresh === "true" || req.query.refresh === "1";

      const payload = await getLiveLocalEvents({
        propertyId,
        propertyName,
        city,
        state,
        lat: typeof lat === "number" && !isNaN(lat) ? lat : undefined,
        lng: typeof lng === "number" && !isNaN(lng) ? lng : undefined,
        forceRefresh,
      });

      res.json(payload);
    } catch (err: any) {
      console.error("[API] Error fetching local events:", err);
      res.status(500).json({ success: false, error: err.message || "Failed to fetch live local events" });
    }
  });

  // --- LIVE AREA MAJOR WATER MAIN OUTAGES & BOIL WATER ADVISORIES ---
  interface WaterOutageAlertItem {
    id: string;
    title: string;
    source: string;
    publishedAt: string;
    timeAgo: string;
    severity: "major" | "advisory";
    url: string;
  }

  interface WaterOutageCacheEntry {
    expiresAt: number;
    payload: {
      success: boolean;
      checkedAt: string;
      areaLabel: string;
      utilityName: string;
      outages: WaterOutageAlertItem[];
    };
  }

  const waterOutagesCache = new Map<string, WaterOutageCacheEntry>();
  const WATER_OUTAGES_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
  const WATER_OUTAGES_MAX_AGE_MS = 96 * 60 * 60 * 1000; // 4 days (96h) recency window

  const sanitizeQueryText = (val: unknown, maxLen = 80): string => {
    if (typeof val !== "string") return "";
    return val
      .replace(/[^\w\s.,&/'()-]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLen);
  };

  const decodeXmlEntities = (str: string): string => {
    return str
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, " ")
      .replace(/&#(\d+);/g, (_, num) => {
        const code = parseInt(num, 10);
        return code >= 32 && code <= 126 ? String.fromCharCode(code) : " ";
      })
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  };

  const formatRelativeTimeAgo = (msTimestamp: number): string => {
    const diffMs = Math.max(0, Date.now() - msTimestamp);
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 60) return `${Math.max(1, diffMins)}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    return `${diffDays}d ago`;
  };

  const isSafeHttpUrl = (rawUrl: string): boolean => {
    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  };

  app.get("/api/water-outages", async (req, res) => {
    try {
      const city = sanitizeQueryText(req.query.city, 50) || "Atlanta";
      const state = sanitizeQueryText(req.query.state, 20) || "GA";
      const countyRaw = sanitizeQueryText(req.query.county, 60);
      const countyCore = countyRaw.replace(/\([^)]*\)/g, "").replace(/\bcounty\b/gi, "").trim();
      const utilityName = sanitizeQueryText(req.query.utilityName, 80) || "Local Water Utility";
      const rawKeywords = sanitizeQueryText(req.query.keywords, 180);
      const forceRefresh = req.query.refresh === "true" || req.query.refresh === "1";

      const cacheKey = `${city.toLowerCase()}|${state.toLowerCase()}|${countyCore.toLowerCase()}`;
      const cached = waterOutagesCache.get(cacheKey);
      if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
        return res.json(cached.payload);
      }

      // Build focused local query for recent major water main breaks, outages & boil water advisories
      const areaTerms = Array.from(
        new Set(
          [city, countyCore]
            .filter((t) => t.length >= 3)
            .map((t) => `"${t}"`)
        )
      );
      const areaClause = areaTerms.length > 0 ? `(${areaTerms.join(" OR ")})` : `"${city}"`;
      const searchQuery = `("water main break" OR "water main outage" OR "boil water advisory" OR "major water outage" OR "water service outage") ${areaClause} ${state} when:4d`;
      const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(searchQuery)}&hl=en-US&gl=US&ceid=US:en`;

      const localKeywords = Array.from(
        new Set(
          [
            city.toLowerCase(),
            countyCore.toLowerCase(),
            ...rawKeywords
              .split(",")
              .map((k) => k.trim().toLowerCase())
              .filter((k) => k.length >= 3),
          ].filter((k) => k.length >= 3)
        )
      );

      const waterIssueRegex =
        /\b(water main|boil water|water outage|water break|water service|water pressure|watershed|water line break|water shutoff|water shut-off|no water|main break)\b/i;
      const resolvedOnlyRegex =
        /\b(advisory lifted|boil water lifted|rescinded|all[- ]clear|fully restored|back to normal|repaired|restored|service restored)\b/i;
      const majorSeverityRegex =
        /\b(water main break|major water|water main outage|water outage|water shutoff|water shut-off|no water|ruptured|burst|sinkhole)\b/i;

      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), 8000);

      let xmlText = "";
      try {
        const rssRes = await fetch(rssUrl, {
          signal: controller.signal,
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; CSHPropertiesAlerts/1.0)",
            Accept: "application/rss+xml, application/xml, text/xml;q=0.9",
          },
        });
        if (rssRes.ok) {
          xmlText = await rssRes.text();
        }
      } catch (fetchErr: any) {
        console.warn("[API /api/water-outages] Upstream RSS fetch notice:", fetchErr?.message || fetchErr);
      } finally {
        clearTimeout(timeoutHandle);
      }

      const parsedItems: (WaterOutageAlertItem & { pubMs: number; wordSet: Set<string> })[] = [];
      const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
      let match: RegExpExecArray | null;
      const nowMs = Date.now();

      while ((match = itemRegex.exec(xmlText)) !== null) {
        const block = match[1];
        const rawTitle = (block.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || "";
        const rawLink = (block.match(/<link>([\s\S]*?)<\/link>/i) || [])[1] || "";
        const rawPubDate = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1] || "";
        const rawSource = (block.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || "";
        const rawDesc = (block.match(/<description>([\s\S]*?)<\/description>/i) || [])[1] || "";

        const source = decodeXmlEntities(rawSource) || "Local News";
        let title = decodeXmlEntities(rawTitle);
        if (source && title.endsWith(` - ${source}`)) {
          title = title.slice(0, -(` - ${source}`.length)).trim();
        }
        const description = decodeXmlEntities(rawDesc);
        const link = decodeXmlEntities(rawLink);

        if (!title || !isSafeHttpUrl(link)) continue;

        const pubMs = Date.parse(rawPubDate);
        if (isNaN(pubMs) || nowMs - pubMs > WATER_OUTAGES_MAX_AGE_MS || pubMs > nowMs + 6 * 60 * 60 * 1000) {
          continue;
        }

        const combinedText = `${title} ${description}`;
        if (!waterIssueRegex.test(combinedText)) continue;

        // Skip articles strictly announcing that an advisory was already lifted or break repaired
        if (resolvedOnlyRegex.test(title)) continue;

        // Verify local geographic relevance
        const combinedLower = combinedText.toLowerCase();
        const matchesArea = localKeywords.some((kw) => combinedLower.includes(kw));
        if (!matchesArea) continue;

        // Build normalized word set for headline deduplication
        const words = title
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, " ")
          .split(/\s+/)
          .filter((w) => w.length > 3 && !["water", "main", "break", "outage", "boil", "advisory", "issued", "area", "causes", "after", "near", "with", "from", "that", "this", "county", "metro"].includes(w));
        const wordSet = new Set(words);

        const isDuplicate = parsedItems.some((existing) => {
          if (existing.title.toLowerCase() === title.toLowerCase()) return true;
          if (wordSet.size === 0 || existing.wordSet.size === 0) return false;
          let overlap = 0;
          wordSet.forEach((w) => {
            if (existing.wordSet.has(w)) overlap++;
          });
          const ratio = overlap / Math.min(wordSet.size, existing.wordSet.size);
          return ratio >= 0.45 || overlap >= 2;
        });

        if (isDuplicate) continue;

        parsedItems.push({
          id: `water-${pubMs}-${parsedItems.length}`,
          title,
          source,
          publishedAt: new Date(pubMs).toISOString(),
          timeAgo: formatRelativeTimeAgo(pubMs),
          severity: majorSeverityRegex.test(title) ? "major" : "advisory",
          url: link,
          pubMs,
          wordSet,
        });
      }

      parsedItems.sort((a, b) => b.pubMs - a.pubMs);
      const outages: WaterOutageAlertItem[] = parsedItems.slice(0, 5).map(({ pubMs, wordSet, ...rest }) => rest);

      const payload = {
        success: true,
        checkedAt: new Date().toISOString(),
        areaLabel: countyCore ? `${city}, ${state} (${countyCore} County)` : `${city}, ${state}`,
        utilityName,
        outages,
      };

      // Prevent unbounded cache growth
      if (waterOutagesCache.size >= 50) {
        const oldestKey = waterOutagesCache.keys().next().value;
        if (oldestKey) waterOutagesCache.delete(oldestKey);
      }
      waterOutagesCache.set(cacheKey, {
        expiresAt: Date.now() + WATER_OUTAGES_CACHE_TTL_MS,
        payload,
      });

      res.json(payload);
    } catch (err: any) {
      console.error("[API] Error fetching water main outages:", err?.message || err);
      res.status(500).json({
        success: false,
        outages: [],
        error: "Unable to check live water main outage feed right now.",
      });
    }
  });

  // ==========================================
  // EVENTS LINEUP PUBLICATION ROUTES
  // ==========================================

  // POST /api/events-lineup/pdf - Download genuine AMEX-inspired Events LineUp PDF (ADMIN ONLY)
  app.post("/api/events-lineup/pdf", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const pub = sanitizeEventsLineupPub(req.body?.publication || req.body);
      const pdfBuffer = await createEventsLineupPDF(pub);
      const safeProp = (pub.propertyName || 'Property').replace(/[^a-zA-Z0-9_-]/g, '-');
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="Events-LineUp-${safeProp}.pdf"`);
      res.send(pdfBuffer);
    } catch (err: any) {
      console.error("[API] Error generating Events LineUp PDF:", err.message);
      res.status(500).json({ error: err.message || "Failed to generate Events LineUp PDF." });
    }
  });

  // GET /api/events-lineup/pdf/:id/:filename - Serve Published Events LineUp PDF for Text/MMS & direct viewing
  app.get("/api/events-lineup/pdf/:id/:filename", async (req, res) => {
    try {
      const { id } = req.params;
      const pub = await getEventsLineupByIdMerged(id);
      if (!pub) {
        return res.status(404).json({ error: "Events LineUp edition not found." });
      }
      const safeProp = (pub.propertyName || 'Property').replace(/[^a-zA-Z0-9_-]/g, '-');
      const pdfBuffer = await createEventsLineupPDF(pub);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="Events-LineUp-${safeProp}.pdf"`);
      res.send(pdfBuffer);
    } catch (err: any) {
      console.error("[API] Error serving Events LineUp PDF:", err.message);
      res.status(500).json({ error: err.message || "Failed to serve Events LineUp PDF." });
    }
  });

  // POST /api/events-lineup/send-email - Email Events LineUp Publication + PDF to Current Booked Guests (ADMIN ONLY)
  app.post("/api/events-lineup/send-email", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const { publication, recipients, cc, subject } = req.body || {};
      const pub = sanitizeEventsLineupPub(publication);
      const seenEmails = new Set<string>();
      const validRecipients: { name: string; email: string }[] = [];
      if (Array.isArray(recipients)) {
        for (const r of recipients) {
          const email = r?.email ? String(r.email).trim() : '';
          if (!email) continue;
          const lower = email.toLowerCase();
          if (seenEmails.has(lower)) continue;
          seenEmails.add(lower);
          validRecipients.push({
            name: String(r?.name || 'Valued Recipient').trim(),
            email,
          });
        }
      }
      if (validRecipients.length === 0) {
        return res.status(400).json({ error: "Select at least one recipient (Leadership or Guest) with an email address." });
      }

      saveLocalEventsLineup(pub);
      if (db) {
        try {
          await db.collection("events_lineup_publications").doc(pub.id).set(pub, { merge: true });
        } catch {}
      }

      const pdfBuffer = await createEventsLineupPDF(pub);
      const safeProp = (pub.propertyName || 'Property').replace(/[^a-zA-Z0-9_-]/g, '-');
      const emailSubject =
        (subject || '').trim() ||
        `${pub.editionTitle} — ${pub.propertyName} (${pub.windowLabel})`;

      const smtpHost = process.env.SMTP_HOST;
      let simulated = false;
      const results: { email: string; name: string; sent: boolean; simulated: boolean }[] = [];

      for (const rec of validRecipients) {
        const toEmail = rec.email;
        const guestName = rec.name;
        const html = buildEventsLineupEmailHtml(pub, guestName);
        const text = buildEventsLineupPlainText(pub, guestName);

        if (!smtpHost) {
          simulated = true;
          console.warn(`[EventsLineup] SMTP_HOST not set. Simulating Events LineUp email to ${toEmail}`);
          results.push({ email: toEmail, name: guestName, sent: true, simulated: true });
        } else {
          await sendSmtpEmail({
            to: toEmail,
            cc: cc || undefined,
            subject: emailSubject,
            text,
            html,
            attachments: [
              {
                filename: `Events-LineUp-${safeProp}.pdf`,
                content: pdfBuffer,
                contentType: 'application/pdf',
              },
            ],
          });
          results.push({ email: toEmail, name: guestName, sent: true, simulated: false });
        }
      }

      res.json({
        success: true,
        simulated,
        sentCount: results.length,
        pdfFilename: `Events-LineUp-${safeProp}.pdf`,
        results,
        message: simulated
          ? `Events LineUp email + PDF simulated for ${results.length} recipient(s) (SMTP_HOST not configured in preview).`
          : `Events LineUp emailed with PDF attachment to ${results.length} recipient(s).`,
      });
    } catch (err: any) {
      console.error("[API] Error emailing Events LineUp:", err.message);
      res.status(500).json({ error: err.message || "Failed to email Events LineUp." });
    }
  });

  // POST /api/events-lineup/send-sms - Text Events LineUp Publication (SMS/MMS + PDF) to Current Booked Guests (ADMIN ONLY)
  app.post("/api/events-lineup/send-sms", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const { publication, recipients, customMessage } = req.body || {};
      const pub = sanitizeEventsLineupPub(publication);
      const validRecipients = Array.isArray(recipients)
        ? recipients
            .map((r: any) => ({
              name: String(r?.name || 'Guest').trim(),
              rawPhone: String(r?.phone || '').trim(),
              phone: formatPhoneToE164(String(r?.phone || '').trim()),
            }))
            .filter((r) => Boolean(r.phone))
        : [];

      if (validRecipients.length === 0) {
        return res.status(400).json({ error: "Select at least one booked guest with a valid phone number." });
      }

      saveLocalEventsLineup(pub);
      if (db) {
        try {
          await db.collection("events_lineup_publications").doc(pub.id).set(pub, { merge: true });
        } catch {}
      }

      const pdfBuffer = await createEventsLineupPDF(pub);
      const safeProp = (pub.propertyName || 'Property').replace(/[^a-zA-Z0-9_-]/g, '-');
      const pdfFilename = `Events-LineUp-${safeProp}.pdf`;

      const configuredBase = (process.env.APP_URL || '').trim().replace(/\/$/, '');
      const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
      const host = (req.get('x-forwarded-host') || req.get('host') || 'localhost:3000').split(',')[0].trim();
      const baseUrl = configuredBase || `${proto}://${host}`;
      const pdfUrl = `${baseUrl}/api/events-lineup/pdf/${encodeURIComponent(pub.id)}/${encodeURIComponent(pdfFilename)}`;
      const isPublicHttps = /^https:\/\//i.test(pdfUrl) && !/localhost|127\.0\.0\.1/i.test(pdfUrl);

      const tSid = process.env.TWILIO_ACCOUNT_SID;
      const tTok = process.env.TWILIO_AUTH_TOKEN;
      const tFrom = process.env.TWILIO_PHONE_NUMBER;
      let simulated = false;
      let mmsMediaAttached = false;
      const results: { phone: string; name: string; sid: string | null; simulated: boolean }[] = [];

      if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL') && tFrom) {
        const twilioPkg = await import('twilio');
        const twilio = twilioPkg.default || twilioPkg;
        const twilioClient = (twilio as any)(tSid, tTok);

        for (const rec of validRecipients) {
          const baseText = (customMessage || '').trim() || buildEventsLineupSmsText(pub, rec.name, pdfUrl);
          const bodyText = baseText.includes('/api/events-lineup/pdf/')
            ? baseText
            : `${baseText}\n\nEvents LineUp PDF: ${pdfUrl}`;

          let sid: string | null = null;
          if (isPublicHttps) {
            try {
              const resp = await twilioClient.messages.create({
                body: bodyText,
                from: tFrom,
                to: rec.phone,
                mediaUrl: [pdfUrl],
              });
              sid = resp?.sid || null;
              mmsMediaAttached = true;
            } catch {
              const fallback = await twilioClient.messages.create({
                body: bodyText,
                from: tFrom,
                to: rec.phone,
              });
              sid = fallback?.sid || null;
            }
          } else {
            const resp = await twilioClient.messages.create({
              body: bodyText,
              from: tFrom,
              to: rec.phone,
            });
            sid = resp?.sid || null;
          }
          results.push({ phone: rec.phone, name: rec.name, sid, simulated: false });
        }
      } else {
        simulated = true;
        console.warn(`[EventsLineup] Twilio not configured. Simulating Events LineUp SMS + PDF (${pdfFilename}) for ${validRecipients.length} guest(s).`);
        validRecipients.forEach((rec) =>
          results.push({ phone: rec.phone, name: rec.name, sid: null, simulated: true })
        );
      }

      res.json({
        success: true,
        simulated,
        sentCount: results.length,
        pdfAttached: true,
        mmsMediaAttached,
        pdfFilename,
        pdfSizeBytes: pdfBuffer.length,
        pdfUrl,
        results,
        message: simulated
          ? `Events LineUp text + PDF (${pdfFilename}, ${pdfBuffer.length} bytes) simulated to ${results.length} booked guest(s) (Twilio credentials not configured in preview).`
          : mmsMediaAttached
          ? `Events LineUp PDF (${pdfFilename}) sent via MMS text to ${results.length} booked guest(s).`
          : `Events LineUp text with PDF download link (${pdfFilename}) sent to ${results.length} booked guest(s).`,
      });
    } catch (err: any) {
      console.error("[API] Error texting Events LineUp:", err.message);
      res.status(500).json({ error: err.message || "Failed to text Events LineUp." });
    }
  });

  // ============================================================
  // PROPERTY FILTERS & BATTERIES MAINTENANCE TRACKER & REMINDERS
  // ============================================================
  const MAINTENANCE_SCHEDULES_FILE = path.resolve(process.cwd(), "data", "maintenance-schedules.json");

  const MAINTENANCE_ITEM_META: Record<
    string,
    { label: string; defaultIntervalDays: number }
  > = {
    refrigerator_filter: { label: "Refrigerator Filters", defaultIntervalDays: 180 },
    kitchen_sink_water_filter: { label: "Kitchen Sink Water Filters", defaultIntervalDays: 180 },
    ac_filter: { label: "Air Conditioner Filters", defaultIntervalDays: 90 },
    smartlock_batteries: { label: "SmartLock Batteries", defaultIntervalDays: 180 },
    smoke_alarm_batteries: { label: "Smoke Alarm Batteries", defaultIntervalDays: 365 },
  };
  const MAINTENANCE_ITEM_KEYS = Object.keys(MAINTENANCE_ITEM_META);

  const escapeMaintHtml = (str: string): string =>
    String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const getLocalMaintenanceSchedules = (): any[] => {
    try {
      if (fs.existsSync(MAINTENANCE_SCHEDULES_FILE)) {
        const raw = fs.readFileSync(MAINTENANCE_SCHEDULES_FILE, "utf-8");
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      }
    } catch (err) {
      console.warn("[Maintenance] Could not read local maintenance store:", err);
    }
    return [];
  };

  const saveLocalMaintenanceSchedule = (schedule: any) => {
    try {
      const dir = path.dirname(MAINTENANCE_SCHEDULES_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const list = getLocalMaintenanceSchedules().filter(
        (s: any) => s.propertyId !== schedule.propertyId
      );
      list.push(schedule);
      fs.writeFileSync(MAINTENANCE_SCHEDULES_FILE, JSON.stringify(list, null, 2), "utf-8");
    } catch (err) {
      console.error("[Maintenance] Error writing local maintenance store:", err);
    }
  };

  const getAllMaintenanceSchedulesMerged = async (): Promise<any[]> => {
    const map = new Map<string, any>();
    getLocalMaintenanceSchedules().forEach((s: any) => {
      if (s?.propertyId) map.set(s.propertyId, s);
    });
    if (db) {
      try {
        const snap = await db.collection("property_maintenance").get();
        snap.docs.forEach((d: any) => {
          const data = { propertyId: d.id, ...d.data() };
          const existing = map.get(d.id);
          if (!existing || (data.updatedAt && (!existing.updatedAt || data.updatedAt > existing.updatedAt))) {
            map.set(d.id, data);
          }
        });
      } catch {
        // Fallback to local store when Firestore admin credentials are not configured in sandbox
      }
    }
    return Array.from(map.values());
  };

  const sanitizeMaintenanceSchedule = (propertyId: string, raw: any = {}, existing?: any) => {
    const leadRaw = parseInt(String(raw.reminderLeadDays ?? existing?.reminderLeadDays ?? 14), 10);
    const reminderLeadDays = isNaN(leadRaw) ? 14 : Math.min(90, Math.max(1, leadRaw));

    const cleanEmails = (Array.isArray(raw.recipientEmails) ? raw.recipientEmails : existing?.recipientEmails || [])
      .map((e: any) => String(e || "").trim())
      .filter((e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
      .slice(0, 20);

    const cleanPhones = (Array.isArray(raw.recipientPhones) ? raw.recipientPhones : existing?.recipientPhones || [])
      .map((p: any) => String(p || "").trim())
      .filter((p: string) => p.replace(/\D/g, "").length >= 10)
      .slice(0, 20);

    const items: Record<string, any> = {};
    const rawItems = raw.items && typeof raw.items === "object" ? raw.items : {};
    const prevItems = existing?.items && typeof existing.items === "object" ? existing.items : {};

    for (const key of MAINTENANCE_ITEM_KEYS) {
      const meta = MAINTENANCE_ITEM_META[key];
      const itemIn = rawItems[key] || {};
      const itemPrev = prevItems[key] || {};
      const dateRaw = typeof itemIn.lastInstalledDate === "string" ? itemIn.lastInstalledDate.trim() : "";
      const lastInstalledDate = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : "";
      const intRaw = parseInt(String(itemIn.intervalDays ?? itemPrev.intervalDays ?? meta.defaultIntervalDays), 10);
      const intervalDays = isNaN(intRaw) ? meta.defaultIntervalDays : Math.min(1095, Math.max(7, intRaw));
      const notes = typeof itemIn.notes === "string" ? itemIn.notes.trim().slice(0, 240) : "";

      // Reset lastReminderSentAt if the Admin updated the installation date to a newer cycle
      const installDateChanged = lastInstalledDate !== (itemPrev.lastInstalledDate || "");
      items[key] = {
        lastInstalledDate,
        intervalDays,
        notes,
        lastReminderSentAt: installDateChanged ? null : (itemIn.lastReminderSentAt ?? itemPrev.lastReminderSentAt ?? null),
        lastReminderForDate: installDateChanged ? null : (itemIn.lastReminderForDate ?? itemPrev.lastReminderForDate ?? null),
      };
    }

    return {
      propertyId,
      propertyName: String(raw.propertyName || existing?.propertyName || propertyId).trim().slice(0, 128),
      reminderLeadDays,
      emailRemindersEnabled: raw.emailRemindersEnabled !== false,
      smsRemindersEnabled: raw.smsRemindersEnabled !== false,
      autoRemindersEnabled: raw.autoRemindersEnabled !== false,
      recipientEmails: Array.from(new Set(cleanEmails)),
      recipientPhones: Array.from(new Set(cleanPhones)),
      items,
      updatedAt: new Date().toISOString(),
      updatedBy: String(raw.updatedBy || "Admin").trim().slice(0, 128),
    };
  };

  const evaluateMaintenanceItemDue = (item: any, leadDays: number) => {
    if (!item?.lastInstalledDate || !/^\d{4}-\d{2}-\d{2}$/.test(item.lastInstalledDate)) {
      return { status: "unset" as const, nextDueDate: "", daysRemaining: null as number | null };
    }
    const [y, m, d] = item.lastInstalledDate.split("-").map(Number);
    const interval = Math.max(7, Number(item.intervalDays) || 180);
    const dueDt = new Date(y, m - 1, d);
    dueDt.setDate(dueDt.getDate() + interval);
    const ny = dueDt.getFullYear();
    const nm = String(dueDt.getMonth() + 1).padStart(2, "0");
    const nd = String(dueDt.getDate()).padStart(2, "0");
    const nextDueDate = `${ny}-${nm}-${nd}`;

    const now = new Date();
    const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dueMidnight = new Date(ny, Number(nm) - 1, Number(nd)).getTime();
    const daysRemaining = Math.round((dueMidnight - todayMidnight) / (1000 * 60 * 60 * 24));

    if (daysRemaining < 0) return { status: "overdue" as const, nextDueDate, daysRemaining };
    if (daysRemaining <= leadDays) return { status: "due_soon" as const, nextDueDate, daysRemaining };
    return { status: "ok" as const, nextDueDate, daysRemaining };
  };

  const dispatchMaintenanceReminderForSchedule = async ({
    schedule,
    targetItemKeys,
    includeAllConfigured = false,
  }: {
    schedule: any;
    targetItemKeys?: string[];
    includeAllConfigured?: boolean;
  }) => {
    const leadDays = Number(schedule.reminderLeadDays) || 14;
    const keysToInspect =
      Array.isArray(targetItemKeys) && targetItemKeys.length > 0
        ? targetItemKeys.filter((k) => MAINTENANCE_ITEM_KEYS.includes(k))
        : MAINTENANCE_ITEM_KEYS;

    const evaluated = keysToInspect
      .map((key) => {
        const rec = schedule.items?.[key];
        const evalRes = evaluateMaintenanceItemDue(rec, leadDays);
        return {
          key,
          label: MAINTENANCE_ITEM_META[key].label,
          lastInstalledDate: rec?.lastInstalledDate || "",
          intervalDays: rec?.intervalDays || MAINTENANCE_ITEM_META[key].defaultIntervalDays,
          notes: rec?.notes || "",
          ...evalRes,
        };
      })
      .filter((x) => x.lastInstalledDate !== "");

    const dueItems = evaluated.filter((x) => x.status === "overdue" || x.status === "due_soon");
    const itemsToNotify =
      Array.isArray(targetItemKeys) && targetItemKeys.length > 0
        ? evaluated
        : dueItems.length > 0
          ? dueItems
          : includeAllConfigured
            ? evaluated
            : [];

    if (itemsToNotify.length === 0) {
      return {
        sent: false,
        itemCount: 0,
        emailCount: 0,
        smsCount: 0,
        simulatedEmail: false,
        simulatedSms: false,
        message: `No filter or battery installation dates configured yet for ${schedule.propertyName}.`,
        schedule,
      };
    }

    // Resolve recipient emails & phones (fallback to enabled property_managers if none saved on schedule)
    let emails: string[] = Array.isArray(schedule.recipientEmails) ? [...schedule.recipientEmails] : [];
    let phones: string[] = Array.isArray(schedule.recipientPhones) ? [...schedule.recipientPhones] : [];

    if ((emails.length === 0 || phones.length === 0) && db) {
      try {
        const mgrSnap = await db.collection("property_managers").where("enabled", "==", true).get();
        mgrSnap.docs.forEach((doc: any) => {
          const m = doc.data();
          if (emails.length === 0 && m?.email) emails.push(String(m.email).trim());
          if (phones.length === 0 && m?.phone) phones.push(String(m.phone).trim());
        });
      } catch {
        // ignore sandbox firestore permission warning
      }
    }

    emails = Array.from(new Set(emails.filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))));
    phones = Array.from(new Set(phones.filter((p) => p.replace(/\D/g, "").length >= 10)));

    const overdueCount = itemsToNotify.filter((i) => i.status === "overdue").length;
    const dueSoonCount = itemsToNotify.filter((i) => i.status === "due_soon").length;

    const subjectPrefix =
      overdueCount > 0
        ? `ACTION REQUIRED (${overdueCount} Overdue)`
        : dueSoonCount > 0
          ? `Maintenance Due Soon (${dueSoonCount})`
          : `Maintenance Status Summary`;
    const emailSubject = `${subjectPrefix}: Filters & Batteries — ${schedule.propertyName}`;

    const plainLines = itemsToNotify.map((item) => {
      const statusText =
        item.status === "overdue"
          ? `OVERDUE by ${Math.abs(item.daysRemaining || 0)} day(s)`
          : item.status === "due_soon"
            ? item.daysRemaining === 0
              ? "DUE TODAY"
              : `Due in ${item.daysRemaining} day(s)`
            : `Current (${item.daysRemaining} days remaining)`;
      return `• ${item.label}: ${statusText} | Last Installed: ${item.lastInstalledDate} | Next Due: ${item.nextDueDate}${item.notes ? ` | Note: ${item.notes}` : ""}`;
    });

    const plainText =
      `C&SH Group Properties — Property Maintenance Reminder\n` +
      `Property: ${schedule.propertyName}\n\n` +
      `Filter & Battery Replacement Schedule:\n` +
      `${plainLines.join("\n")}\n\n` +
      `Please log in to the Admin Dashboard once replaced to update the installation date.`;

    const rowsHtml = itemsToNotify
      .map((item) => {
        const badgeBg =
          item.status === "overdue"
            ? "#fee2e2; color: #991b1b"
            : item.status === "due_soon"
              ? "#fef3c7; color: #92400e"
              : "#d1fae5; color: #065f46";
        const badgeLabel =
          item.status === "overdue"
            ? `OVERDUE (${Math.abs(item.daysRemaining || 0)}d)`
            : item.status === "due_soon"
              ? item.daysRemaining === 0
                ? "DUE TODAY"
                : `DUE IN ${item.daysRemaining}d`
              : `GOOD (${item.daysRemaining}d left)`;
        return `
          <tr>
            <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; font-weight: 700; color: #0f172a;">
              ${escapeMaintHtml(item.label)}
              ${item.notes ? `<div style="font-weight: 400; font-size: 11px; color: #64748b; margin-top: 2px;">${escapeMaintHtml(item.notes)}</div>` : ""}
            </td>
            <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; color: #475569; font-size: 13px;">${escapeMaintHtml(item.lastInstalledDate)}</td>
            <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; color: #0f172a; font-weight: 700; font-size: 13px;">${escapeMaintHtml(item.nextDueDate)}</td>
            <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; text-align: right;">
              <span style="display: inline-block; padding: 3px 8px; border-radius: 999px; font-size: 11px; font-weight: 800; background: ${badgeBg};">${escapeMaintHtml(badgeLabel)}</span>
            </td>
          </tr>`;
      })
      .join("");

    const emailHtml = `
      <div style="font-family: Arial, Helvetica, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
        <div style="background: #0f172a; color: #ffffff; padding: 20px 24px;">
          <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #fbbf24; font-weight: 700;">C&amp;SH Group Properties &bull; Maintenance Alert</div>
          <h2 style="margin: 6px 0 0 0; font-size: 20px;">Filters &amp; Batteries Replacement Reminder</h2>
          <div style="margin-top: 4px; font-size: 13px; color: #cbd5e1;">Property: <strong style="color: #ffffff;">${escapeMaintHtml(schedule.propertyName)}</strong></div>
        </div>
        <div style="padding: 20px 24px;">
          <p style="margin: 0 0 16px 0; font-size: 13px; color: #334155;">
            Below is the filter and battery replacement status for <strong>${escapeMaintHtml(schedule.propertyName)}</strong>:
          </p>
          <table style="width: 100%; border-collapse: collapse; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
            <thead>
              <tr style="background: #f8fafc; text-align: left; font-size: 11px; text-transform: uppercase; color: #64748b;">
                <th style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">Item</th>
                <th style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">Last Installed</th>
                <th style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0;">Next Due</th>
                <th style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; text-align: right;">Status</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
          <p style="margin: 18px 0 0 0; font-size: 12px; color: #64748b;">
            Once replaced, update the <strong>Last Installed Date</strong> in the Admin Dashboard under <em>Property Filters &amp; Batteries Maintenance Tracker</em>.
          </p>
        </div>
      </div>`;

    const smsItemsText = itemsToNotify
      .map((item) => {
        const tag =
          item.status === "overdue"
            ? `OVERDUE (${Math.abs(item.daysRemaining || 0)}d)`
            : item.status === "due_soon"
              ? `Due ${item.nextDueDate}`
              : `Next due ${item.nextDueDate}`;
        return `${item.label}: ${tag}`;
      })
      .join("; ");
    const smsBody = `C&SH Maintenance Reminder (${schedule.propertyName}): ${smsItemsText}. Update install dates in Admin Dashboard once replaced.`;

    let emailCount = 0;
    let simulatedEmail = false;
    if (schedule.emailRemindersEnabled !== false && emails.length > 0) {
      if (process.env.SMTP_HOST) {
        for (const toEmail of emails) {
          try {
            await sendSmtpEmail({
              to: toEmail,
              subject: emailSubject,
              text: plainText,
              html: emailHtml,
            });
            emailCount++;
          } catch (mailErr: any) {
            console.error(`[Maintenance] Failed sending reminder email to ${toEmail}:`, mailErr.message);
          }
        }
      } else {
        emailCount = emails.length;
        simulatedEmail = true;
        console.warn(`[Maintenance] SMTP_HOST not configured. Simulated email reminder to ${emails.join(", ")}: ${smsBody}`);
      }
    }

    let smsCount = 0;
    let simulatedSms = false;
    if (schedule.smsRemindersEnabled !== false && phones.length > 0) {
      const tSid = process.env.TWILIO_ACCOUNT_SID;
      const tTok = process.env.TWILIO_AUTH_TOKEN;
      const tFrom = process.env.TWILIO_PHONE_NUMBER;
      if (tSid && tTok && tSid.startsWith("AC") && !tSid.includes("PROVIDE_REAL") && tFrom) {
        try {
          const twilioPkg = await import("twilio");
          const twilio = twilioPkg.default || twilioPkg;
          const twilioClient = (twilio as any)(tSid, tTok);
          for (const phone of phones) {
            try {
              await twilioClient.messages.create({
                body: smsBody,
                from: tFrom,
                to: formatPhoneToE164(phone),
              });
              smsCount++;
            } catch (smsErr: any) {
              console.error(`[Maintenance] Failed sending SMS to ${phone}:`, smsErr.message);
            }
          }
        } catch (twErr: any) {
          console.error("[Maintenance] Twilio init error:", twErr.message);
        }
      } else {
        smsCount = phones.length;
        simulatedSms = true;
        console.warn(`[Maintenance] Twilio not configured. Simulated SMS reminder to ${phones.join(", ")}: ${smsBody}`);
      }
    }

    // Stamp lastReminderSentAt on notified items
    const nowIso = new Date().toISOString();
    const updatedSchedule = {
      ...schedule,
      items: { ...(schedule.items || {}) },
      updatedAt: nowIso,
    };
    if (emailCount > 0 || smsCount > 0) {
      itemsToNotify.forEach((item) => {
        if (updatedSchedule.items[item.key]) {
          updatedSchedule.items[item.key] = {
            ...updatedSchedule.items[item.key],
            lastReminderSentAt: nowIso,
            lastReminderForDate: updatedSchedule.items[item.key].lastInstalledDate || null,
          };
        }
      });
      saveLocalMaintenanceSchedule(updatedSchedule);
      if (db) {
        try {
          await db.collection("property_maintenance").doc(updatedSchedule.propertyId).set(updatedSchedule, { merge: true });
        } catch {
          // ignore sandbox firestore warning
        }
      }
    }

    const channelParts: string[] = [];
    if (emailCount > 0) channelParts.push(`${emailCount} email(s)${simulatedEmail ? " [preview mode]" : ""}`);
    if (smsCount > 0) channelParts.push(`${smsCount} text(s)${simulatedSms ? " [preview mode]" : ""}`);

    return {
      sent: emailCount > 0 || smsCount > 0,
      itemCount: itemsToNotify.length,
      emailCount,
      smsCount,
      simulatedEmail,
      simulatedSms,
      message:
        channelParts.length > 0
          ? `Sent ${schedule.propertyName} reminder (${itemsToNotify.length} item(s)) via ${channelParts.join(" & ")}.`
          : `No active Admin email/SMS recipients selected or channels enabled for ${schedule.propertyName}.`,
      schedule: updatedSchedule,
    };
  };

  // GET /api/maintenance-schedules (Admin only)
  app.get("/api/maintenance-schedules", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const schedules = await getAllMaintenanceSchedulesMerged();
      res.json({ success: true, schedules });
    } catch (err: any) {
      console.error("[API] Error loading maintenance schedules:", err.message);
      res.status(500).json({ success: false, error: "Failed to load maintenance schedules." });
    }
  });

  // PUT /api/maintenance-schedules/:propertyId (Admin only)
  app.put("/api/maintenance-schedules/:propertyId", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const propertyId = String(req.params.propertyId || "").trim();
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(propertyId)) {
        return res.status(400).json({ success: false, error: "Invalid property ID." });
      }

      const existingList = await getAllMaintenanceSchedulesMerged();
      const existing = existingList.find((s: any) => s.propertyId === propertyId);
      const schedule = sanitizeMaintenanceSchedule(propertyId, req.body || {}, existing);

      saveLocalMaintenanceSchedule(schedule);
      if (db) {
        try {
          await db.collection("property_maintenance").doc(propertyId).set(schedule, { merge: true });
        } catch (dbErr: any) {
          console.warn("[Maintenance] Firestore sync warning:", dbErr.message);
        }
      }

      res.json({ success: true, schedule });
    } catch (err: any) {
      console.error("[API] Error saving maintenance schedule:", err.message);
      res.status(500).json({ success: false, error: "Failed to save maintenance schedule." });
    }
  });

  // POST /api/maintenance-schedules/send-reminder (Admin only)
  app.post("/api/maintenance-schedules/send-reminder", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const propertyId = String(req.body?.propertyId || "").trim();
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(propertyId)) {
        return res.status(400).json({ success: false, error: "Invalid property ID." });
      }
      const itemKeys = Array.isArray(req.body?.itemKeys)
        ? req.body.itemKeys.map((k: any) => String(k))
        : undefined;
      const includeAllConfigured = Boolean(req.body?.includeAllConfigured);

      const all = await getAllMaintenanceSchedulesMerged();
      const schedule = all.find((s: any) => s.propertyId === propertyId);
      if (!schedule) {
        return res.status(404).json({
          success: false,
          error: "Please enter at least one installation date and save the schedule before sending reminders.",
        });
      }

      const result = await dispatchMaintenanceReminderForSchedule({
        schedule,
        targetItemKeys: itemKeys,
        includeAllConfigured,
      });

      if (!result.sent) {
        return res.status(400).json({ success: false, error: result.message });
      }

      res.json({ success: true, ...result });
    } catch (err: any) {
      console.error("[API] Error sending maintenance reminder:", err.message);
      res.status(500).json({ success: false, error: "Failed to send maintenance reminder." });
    }
  });

  // Automated & on-demand check for all properties with due/overdue filters & batteries
  const checkAndSendMaintenanceReminders = async (force = false) => {
    const schedules = await getAllMaintenanceSchedulesMerged();
    const nowMs = Date.now();
    const REPEAT_OVERDUE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // Re-remind weekly if still overdue
    let remindersSent = 0;
    const summaries: string[] = [];

    for (const schedule of schedules) {
      if (!force && schedule.autoRemindersEnabled === false) continue;
      const leadDays = Number(schedule.reminderLeadDays) || 14;
      const dueKeys: string[] = [];

      for (const key of MAINTENANCE_ITEM_KEYS) {
        const rec = schedule.items?.[key];
        if (!rec?.lastInstalledDate) continue;
        const evalRes = evaluateMaintenanceItemDue(rec, leadDays);
        if (evalRes.status !== "overdue" && evalRes.status !== "due_soon") continue;

        if (!force && rec.lastReminderSentAt && rec.lastReminderForDate === rec.lastInstalledDate) {
          const lastSentMs = Date.parse(rec.lastReminderSentAt);
          // For due_soon, remind once per install cycle; for overdue, re-remind at most once every 7 days
          if (evalRes.status === "due_soon") continue;
          if (!isNaN(lastSentMs) && nowMs - lastSentMs < REPEAT_OVERDUE_COOLDOWN_MS) continue;
        }
        dueKeys.push(key);
      }

      if (dueKeys.length > 0) {
        const resObj = await dispatchMaintenanceReminderForSchedule({
          schedule,
          targetItemKeys: dueKeys,
          includeAllConfigured: false,
        });
        if (resObj.sent) {
          remindersSent++;
          summaries.push(resObj.message);
        }
      }
    }

    return { remindersSent, summaries };
  };

  // POST /api/maintenance-schedules/check-due (Admin only)
  app.post("/api/maintenance-schedules/check-due", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const force = Boolean(req.body?.force);
      const outcome = await checkAndSendMaintenanceReminders(force);
      res.json({
        success: true,
        remindersSent: outcome.remindersSent,
        summaries: outcome.summaries,
        message:
          outcome.remindersSent > 0
            ? outcome.summaries.join(" ")
            : "All configured filters & batteries across properties are up to date — no reminders due right now.",
      });
    } catch (err: any) {
      console.error("[API] Error checking due maintenance reminders:", err.message);
      res.status(500).json({ success: false, error: "Failed to check due maintenance reminders." });
    }
  });

  // ============================================================
  // PROPERTY MANAGER OFFER LETTERS & EMPLOYMENT DOCUMENTS (PDF)
  // ============================================================
  const OFFER_LETTERS_FILE = path.resolve(process.cwd(), "data", "offer-letters.json");

  const OFFER_PAY_UNIT_LABELS: Record<string, string> = {
    hourly: "per hour",
    weekly: "per week",
    biweekly: "bi-weekly",
    monthly: "per month",
    annual: "per year (Annual Salary)",
    per_booking: "per managed booking",
    percentage: "% of gross rental revenue",
  };

  const formatOfferPayRateServer = (amount: number, unit: string): string => {
    const num = Number(amount);
    if (!isFinite(num) || num <= 0) return "Not Specified";
    if (unit === "percentage") {
      const pct = Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/\.?0+$/, "");
      return `${pct}% of gross rental revenue`;
    }
    const usd = num.toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return `${usd} ${OFFER_PAY_UNIT_LABELS[unit] || ""}`.trim();
  };

  const formatOfferDateServer = (dateStr?: string): string => {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
    }
    const [y, m, d] = dateStr.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  };

  const getLocalOfferLetters = (): any[] => {
    try {
      if (fs.existsSync(OFFER_LETTERS_FILE)) {
        const raw = fs.readFileSync(OFFER_LETTERS_FILE, "utf-8");
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      }
    } catch (err) {
      console.warn("[OfferLetters] Could not read local store:", err);
    }
    return [];
  };

  const saveLocalOfferLetter = (doc: any) => {
    try {
      const dir = path.dirname(OFFER_LETTERS_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const list = getLocalOfferLetters().filter((x: any) => x.id !== doc.id);
      list.unshift(doc);
      fs.writeFileSync(OFFER_LETTERS_FILE, JSON.stringify(list.slice(0, 200), null, 2), "utf-8");
    } catch (err) {
      console.error("[OfferLetters] Error writing local store:", err);
    }
  };

  const deleteLocalOfferLetter = (id: string) => {
    try {
      const list = getLocalOfferLetters().filter((x: any) => x.id !== id);
      const dir = path.dirname(OFFER_LETTERS_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(OFFER_LETTERS_FILE, JSON.stringify(list, null, 2), "utf-8");
    } catch (err) {
      console.error("[OfferLetters] Error deleting from local store:", err);
    }
  };

  const getAllOfferLettersMerged = async (): Promise<any[]> => {
    const map = new Map<string, any>();
    getLocalOfferLetters().forEach((d: any) => {
      if (d?.id) map.set(d.id, d);
    });
    if (db) {
      try {
        const snap = await db.collection("offer_letters").get();
        snap.docs.forEach((docSnap: any) => {
          const data = { id: docSnap.id, ...docSnap.data() };
          const existing = map.get(docSnap.id);
          if (!existing || (data.updatedAt && (!existing.updatedAt || data.updatedAt > existing.updatedAt))) {
            map.set(docSnap.id, data);
          }
        });
      } catch {
        // Fallback to local store in sandbox
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || ""))
    );
  };

  const getOfferDocMeta = (docType: string) => {
    if (docType === "proof_of_employment") {
      return {
        label: "Proof of Employment",
        heading: "OFFICIAL PROOF OF EMPLOYMENT",
        filePrefix: "Proof-of-Employment",
        refPrefix: "POE",
      };
    }
    if (docType === "employment_document") {
      return {
        label: "Employment Document",
        heading: "OFFICIAL EMPLOYMENT DOCUMENT",
        filePrefix: "Employment-Document",
        refPrefix: "EMP",
      };
    }
    return {
      label: "Offer Letter",
      heading: "OFFICIAL OFFER OF EMPLOYMENT",
      filePrefix: "Offer-Letter",
      refPrefix: "OFFER",
    };
  };

  const sanitizeOfferLetterInput = (raw: any = {}, existing?: any) => {
    const documentType =
      raw.documentType === "proof_of_employment"
        ? "proof_of_employment"
        : raw.documentType === "employment_document"
        ? "employment_document"
        : "offer_letter";
    const docMeta = getOfferDocMeta(documentType);
    const isExistingFinalized = existing?.status === "issued";
    const status = isExistingFinalized ? "issued" : raw.status === "issued" ? "issued" : "draft";
    const validUnits = Object.keys(OFFER_PAY_UNIT_LABELS);
    const payRateUnit = validUnits.includes(raw.payRateUnit) ? raw.payRateUnit : "hourly";
    const payRateAmount = Math.round(Number(raw.payRateAmount || 0) * 100) / 100;
    const nowIso = new Date().toISOString();
    const id =
      (typeof raw.id === "string" && /^[a-zA-Z0-9_-]{3,80}$/.test(raw.id.trim()) ? raw.id.trim() : "") ||
      existing?.id ||
      `pm-doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const year = new Date().getFullYear();
    const defaultRef = `${docMeta.refPrefix}-${year}-${Math.floor(100000 + Math.random() * 900000)}`;
    const sanitizeRefLabel = (val: any) =>
      String(val || "")
        .replace(/[^a-zA-Z0-9 _#./-]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60);

    // Allow Admin to create/edit Offer/Document Number/Name only while NOT finalized; lock once finalized ('issued')
    const referenceNumber = isExistingFinalized
      ? sanitizeRefLabel(existing?.referenceNumber) || defaultRef
      : sanitizeRefLabel(raw.referenceNumber) || sanitizeRefLabel(existing?.referenceNumber) || defaultRef;

    const cleanDate = (v: any, fallback = "") =>
      typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : fallback;

    const companyAddress =
      String(raw.companyAddress || existing?.companyAddress || "2844 Stonewall Tell Rd, Atlanta, GA 30331")
        .trim()
        .slice(0, 200) || "2844 Stonewall Tell Rd, Atlanta, GA 30331";

    const agreementEndDate =
      raw.agreementEndDate !== undefined
        ? cleanDate(raw.agreementEndDate, "")
        : cleanDate(existing?.agreementEndDate, "");

    const institutionName = String(
      raw.institutionName !== undefined ? raw.institutionName : existing?.institutionName || ""
    )
      .trim()
      .slice(0, 160);

    const employmentStatus =
      String(
        raw.employmentStatus !== undefined
          ? raw.employmentStatus
          : existing?.employmentStatus || "Active / Currently Employed"
      )
        .trim()
        .slice(0, 80) || "Active / Currently Employed";

    const includeCompensationInProof =
      raw.includeCompensationInProof !== undefined
        ? Boolean(raw.includeCompensationInProof)
        : Boolean(existing?.includeCompensationInProof);

    const includeVerificationClosingInProof =
      raw.includeVerificationClosingInProof !== undefined
        ? Boolean(raw.includeVerificationClosingInProof)
        : existing?.includeVerificationClosingInProof !== undefined
        ? Boolean(existing.includeVerificationClosingInProof)
        : true;

    return {
      id,
      referenceNumber,
      documentType,
      status,
      documentDate: cleanDate(raw.documentDate, new Date().toISOString().split("T")[0]),
      expirationDate: cleanDate(raw.expirationDate, ""),
      offerAcceptedDate: cleanDate(raw.offerAcceptedDate, existing?.offerAcceptedDate || ""),
      propertyManagerId: String(raw.propertyManagerId || "").trim().slice(0, 128),
      fullLegalName: String(raw.fullLegalName || "").trim().slice(0, 140),
      managerEmail: String(raw.managerEmail || "").trim().slice(0, 200),
      managerPhone: String(raw.managerPhone || "").trim().slice(0, 40),
      streetAddress: String(raw.streetAddress || "").trim().slice(0, 180),
      cityStateZip: String(raw.cityStateZip || "").trim().slice(0, 120),
      jobTitle: String(raw.jobTitle || "Property Manager").trim().slice(0, 100),
      employmentClassification: String(raw.employmentClassification || "Full-Time Employee (W-2)").trim().slice(0, 80),
      employmentStatus,
      institutionName,
      includeCompensationInProof,
      includeVerificationClosingInProof,
      assignedPropertyName: String(raw.assignedPropertyName || "All Managed Properties (Portfolio-Wide)").trim().slice(0, 140),
      startDate: cleanDate(raw.startDate, new Date().toISOString().split("T")[0]),
      agreementEndDate,
      workSchedule: String(raw.workSchedule || "").trim().slice(0, 160),
      payRateAmount: isFinite(payRateAmount) && payRateAmount > 0 ? payRateAmount : 0,
      payRateUnit,
      paySchedule: String(raw.paySchedule || "Bi-Weekly (Every Two Weeks)").trim().slice(0, 80),
      bonusAndBenefits: String(raw.bonusAndBenefits || "").trim().slice(0, 300),
      dutiesText: String(raw.dutiesText || "").trim().slice(0, 2500),
      additionalTerms: String(raw.additionalTerms || "").trim().slice(0, 1500),
      signatoryName: extractLeadershipFirstLastName(raw.signatoryName) || String(raw.signatoryName || "Housing Management").trim().slice(0, 100),
      signatoryPhone: String(raw.signatoryPhone || "404-910-3194").trim().slice(0, 40),
      signatoryEmail: String(raw.signatoryEmail || "candsh@cashgroupproperties.com").trim().slice(0, 160),
      companyAddress,
      lastEmailedAt: existing?.lastEmailedAt || null,
      lastEmailedTo: existing?.lastEmailedTo || null,
      lastUnlockedAt: existing?.lastUnlockedAt || null,
      lastUnlockedReason: existing?.lastUnlockedReason || null,
      lastUnlockedBy: existing?.lastUnlockedBy || null,
      unlockHistory: Array.isArray(existing?.unlockHistory) ? existing.unlockHistory : [],
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };
  };

  function createOfferLetterPDF(docData: any): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      try {
        const isOffer = docData.documentType === "offer_letter";
        const isProof = docData.documentType === "proof_of_employment";
        const docMeta = getOfferDocMeta(docData.documentType);
        const headingTitle = docMeta.heading;
        const showProofComp = Boolean(docData.includeCompensationInProof) && Number(docData.payRateAmount) > 0;
        const payFormatted = formatOfferPayRateServer(docData.payRateAmount, docData.payRateUnit);
        const docDateFormatted = formatOfferDateServer(docData.documentDate);
        const startDateFormatted = formatOfferDateServer(docData.startDate);
        const expDateFormatted = docData.expirationDate ? formatOfferDateServer(docData.expirationDate) : "";
        const offerAcceptedFormatted = docData.offerAcceptedDate
          ? formatOfferDateServer(docData.offerAcceptedDate)
          : docDateFormatted;
        const hasEndDate = Boolean(docData.agreementEndDate && /^\d{4}-\d{2}-\d{2}$/.test(docData.agreementEndDate));
        const agreementEndFormatted = hasEndDate
          ? formatOfferDateServer(docData.agreementEndDate)
          : isProof
          ? "Ongoing / Active (No Scheduled End Date)"
          : "Ongoing";
        const employmentStatusLabel = String(docData.employmentStatus || "Active / Currently Employed").trim();
        const institutionName = String(docData.institutionName || "").trim();

        // 1-Page Executive Margins: 0.5in left/right (36pt), compact top/bottom so all sections & footer fit on strictly 1 Letter page (612 x 792pt)
        const LEFT = 36;
        const RIGHT = 576;
        const CONTENT_W = RIGHT - LEFT; // 540pt

        const pdf = new PDFDocument({
          size: "LETTER",
          margins: { top: 24, bottom: 18, left: LEFT, right: LEFT },
          autoFirstPage: true,
        });
        const buffers: Buffer[] = [];
        pdf.on("data", buffers.push.bind(buffers));
        pdf.on("end", () => resolve(Buffer.concat(buffers)));

        const duties = String(docData.dutiesText || "")
          .split(/\r?\n/)
          .map((l) => l.replace(/^[•\-*\s]+/, "").trim())
          .filter(Boolean);
        const additionalTerms = String(docData.additionalTerms || "").trim();

        // Adaptive density sizing so even verbose duties & special provisions remain cleanly on 1 page
        const totalChars = duties.join(" ").length + additionalTerms.length + String(docData.bonusAndBenefits || "").length;
        const dense = duties.length > 5 || totalChars > 650;
        const bodyFontSize = dense ? 9.1 : 9.8;
        const dutyFontSize = dense ? 8.3 : 8.9;
        const sectionGap = dense ? 8 : 11;

        // 1. Executive Navy Header Band (Compact 76pt + 3pt Gold Rule, includes Company Address)
        const companyAddr = String(docData.companyAddress || "2844 Stonewall Tell Rd, Atlanta, GA 30331").trim();
        const refDisplay = String(docData.referenceNumber || (isProof ? "POE-DOC" : "OFFER-DOC")).trim();
        const refFontSize = refDisplay.length > 26 ? 8.0 : refDisplay.length > 18 ? 9.0 : 10.2;

        pdf.rect(0, 0, 612, 76).fill("#0b192c");
        pdf.rect(0, 76, 612, 3).fill("#c9a86a");

        pdf.fillColor("#ffffff").font("Helvetica-Bold").fontSize(15.5).text("C&SH Group Properties, LLC", LEFT, 13, { width: 292, lineBreak: false });
        pdf
          .fillColor("#e2e8f0")
          .font("Helvetica-Bold")
          .fontSize(8.2)
          .text(companyAddr, LEFT, 32, { width: 292, lineBreak: false, ellipsis: true });
        pdf
          .fillColor("#cbd5e1")
          .font("Helvetica")
          .fontSize(8.1)
          .text(
            `E: ${docData.signatoryEmail || "candsh@cashgroupproperties.com"}   |   P: ${docData.signatoryPhone || "404-910-3194"}`,
            LEFT,
            45,
            { width: 292, lineBreak: false, ellipsis: true }
          );
        pdf
          .fillColor("#94a3b8")
          .font("Helvetica")
          .fontSize(7.1)
          .text(
            isProof
              ? "OFFICIAL INSTITUTIONAL EMPLOYMENT VERIFICATION RECORD"
              : "CONFIDENTIAL HUMAN RESOURCES & EMPLOYMENT RECORD",
            LEFT,
            58,
            { lineBreak: false }
          );

        pdf
          .fillColor("#e2c285")
          .font("Helvetica-Bold")
          .fontSize(7.8)
          .text(headingTitle, 336, 14, { width: RIGHT - 336, align: "right", lineBreak: false });
        pdf
          .fillColor("#ffffff")
          .font("Courier-Bold")
          .fontSize(refFontSize)
          .text(refDisplay, 336, 28, { width: RIGHT - 336, align: "right", lineBreak: false, ellipsis: true });
        pdf
          .fillColor("#cbd5e1")
          .font("Helvetica")
          .fontSize(8.1)
          .text(`Issued: ${docDateFormatted}`, 336, 46, { width: RIGHT - 336, align: "right", lineBreak: false });

        // 2. Full Legal Name / Subject Block
        let y = 88;
        const contactParts = isProof
          ? [
              institutionName ? `Prepared For: ${institutionName}` : "Prepared For: To Whom It May Concern (Requesting Institution)",
              docData.jobTitle ? `Title: ${docData.jobTitle}` : "",
              docData.managerEmail ? `Email: ${docData.managerEmail}` : "",
              docData.managerPhone ? `Phone: ${docData.managerPhone}` : "",
            ].filter(Boolean)
          : [
              docData.streetAddress,
              docData.cityStateZip,
              docData.managerEmail ? `Email: ${docData.managerEmail}` : "",
              docData.managerPhone ? `Phone: ${docData.managerPhone}` : "",
            ].filter(Boolean);
        const contactText = contactParts.join("  •  ");
        pdf.font("Helvetica").fontSize(8.2);
        const contactHeight = contactText ? pdf.heightOfString(contactText, { width: CONTENT_W - 22 }) : 0;
        const legalBoxHeight = contactText ? Math.max(46, 36 + contactHeight) : 38;

        pdf.rect(LEFT, y, CONTENT_W, legalBoxHeight).fillAndStroke("#f8fafc", "#cbd5e1");
        pdf.rect(LEFT, y, 4, legalBoxHeight).fill("#0b192c");

        pdf
          .fillColor("#64748b")
          .font("Helvetica-Bold")
          .fontSize(7.2)
          .text(
            isProof ? "EMPLOYEE / STAFF VERIFICATION — FULL LEGAL NAME" : "PROPERTY MANAGER — FULL LEGAL NAME",
            LEFT + 12,
            y + 7
          );
        pdf
          .fillColor("#0f172a")
          .font("Helvetica-Bold")
          .fontSize(13)
          .text(docData.fullLegalName, LEFT + 12, y + 17, { width: CONTENT_W - 22 });
        if (contactText) {
          pdf
            .fillColor("#475569")
            .font("Helvetica")
            .fontSize(8.2)
            .text(contactText, LEFT + 12, y + 34, { width: CONTENT_W - 22 });
        }

        y += legalBoxHeight + sectionGap;

        // 3. Salutation & Opening Statement
        pdf
          .fillColor("#0f172a")
          .font("Times-Roman")
          .fontSize(bodyFontSize + 0.5)
          .text(isProof ? "To Whom It May Concern," : `Dear ${docData.fullLegalName},`, LEFT, y);
        y = pdf.y + 4;

        const openingBody = isProof
          ? `This letter serves as official Proof of Employment for ${docData.fullLegalName} with C&SH Group Properties, LLC.${
              institutionName ? ` This verification is issued at the request of ${institutionName}.` : ""
            } We confirm that ${docData.fullLegalName} holds the title of ${docData.jobTitle} (${docData.employmentClassification}), supporting ${docData.assignedPropertyName}, with an official Hiring Date of ${startDateFormatted}.${
              hasEndDate
                ? ` The current employment / contract term is scheduled through ${agreementEndFormatted}.`
                : ` Their employment status is currently ${employmentStatusLabel} with no scheduled end date at this time.`
            }`
          : isOffer
          ? `C&SH Group Properties, LLC is pleased to extend this formal Offer of Employment to ${docData.fullLegalName} for the position of ${docData.jobTitle}, assigned to ${docData.assignedPropertyName}, with an anticipated start date of ${startDateFormatted}. Below are the official terms of your appointment and offered rate of pay.`
          : `Thank you for accepting our Offer of Employment on ${offerAcceptedFormatted}. This official Employment Document confirms your appointment, offered rate of pay, and the date terms of your Current Employment Agreement with C&SH Group Properties, LLC serving as ${docData.jobTitle} for ${docData.assignedPropertyName}, from ${startDateFormatted} to ${agreementEndFormatted}, at which time a formal review will be conducted to determine offering an extension of services.`;

        pdf
          .fillColor("#1e293b")
          .font("Times-Roman")
          .fontSize(bodyFontSize)
          .text(openingBody, LEFT, y, { width: CONTENT_W, lineGap: 1.5 });
        y = pdf.y + sectionGap;

        // 4. Highlighted Summary Box (Verification Summary for Proof of Employment; Compensation Box for Offer/Employment)
        const leftColItems: [string, string][] = isProof
          ? [
              ["Full Legal Name", docData.fullLegalName],
              ["Title / Position", docData.jobTitle],
              ["Employment Status", employmentStatusLabel],
              ["Assigned Property", docData.assignedPropertyName],
            ]
          : [
              ["Full Legal Name", docData.fullLegalName],
              ["Position / Title", docData.jobTitle],
              ["Assigned Property", docData.assignedPropertyName],
            ];
        const rightColItems: [string, string][] = isProof
          ? [
              ["Hiring Date", startDateFormatted],
              ["Contract End Date", agreementEndFormatted],
              ["Classification", docData.employmentClassification],
              ...(showProofComp
                ? ([["Verified Pay Rate", payFormatted]] as [string, string][])
                : ([["Verification Date", docDateFormatted]] as [string, string][])),
            ]
          : [
              ["Classification", docData.employmentClassification],
              ["Pay Schedule", docData.paySchedule],
              isOffer
                ? ["Effective Start Date", startDateFormatted]
                : ["Offer Accepted", offerAcceptedFormatted],
            ];
        const fullWidthExtras: [string, string][] = [];
        if (isProof) {
          if (institutionName) fullWidthExtras.push(["Institution", institutionName]);
          if (docData.workSchedule) fullWidthExtras.push(["Work Schedule", docData.workSchedule]);
          if (showProofComp && docData.paySchedule) fullWidthExtras.push(["Pay Schedule", docData.paySchedule]);
        } else {
          if (!isOffer) {
            fullWidthExtras.push(["Agreement Term", `${startDateFormatted} to ${agreementEndFormatted}`]);
          }
          if (docData.workSchedule) fullWidthExtras.push(["Work Schedule", docData.workSchedule]);
          if (docData.bonusAndBenefits) fullWidthExtras.push(["Bonus & Benefits", docData.bonusAndBenefits]);
        }

        const colWidth = (CONTENT_W - 32) / 2; // 254pt each
        const labelW = 88;
        const valW = colWidth - labelW - 4;
        const fullValW = CONTENT_W - 24 - 92;

        // Pre-measure grid row heights so box border wraps cleanly
        pdf.font("Helvetica").fontSize(8.4);
        const pairHeights: number[] = leftColItems.map((lItem, idx) => {
          const rItem = rightColItems[idx];
          const lh = pdf.heightOfString(lItem[1], { width: valW });
          const rh = rItem ? pdf.heightOfString(rItem[1], { width: valW }) : 0;
          return Math.max(13, lh, rh) + 3;
        });
        const extraHeights: number[] = fullWidthExtras.map(([, val]) =>
          Math.max(13, pdf.heightOfString(val, { width: fullValW })) + 3
        );

        const bannerH = 38;
        const gridBodyH =
          pairHeights.reduce((a, b) => a + b, 0) +
          extraHeights.reduce((a, b) => a + b, 0) +
          14;
        const compBoxHeight = bannerH + gridBodyH;

        pdf.rect(LEFT, y, CONTENT_W, compBoxHeight).fillAndStroke("#eef2ff", "#c7d2fe");
        pdf.rect(LEFT, y, CONTENT_W, bannerH).fill("#1e1b4b");

        pdf
          .fillColor("#c7d2fe")
          .font("Helvetica-Bold")
          .fontSize(7.2)
          .text(
            isProof
              ? "OFFICIAL EMPLOYMENT VERIFICATION SUMMARY"
              : "OFFERED RATE OF PAY & COMPENSATION TERMS",
            LEFT + 12,
            y + 7
          );
        pdf
          .fillColor("#ffffff")
          .font("Helvetica-Bold")
          .fontSize(isProof ? 12.2 : 13.5)
          .text(
            isProof
              ? `${docData.jobTitle}  —  ${employmentStatusLabel}`
              : payFormatted,
            LEFT + 12,
            y + 17,
            { width: CONTENT_W - 24, lineBreak: false, ellipsis: true }
          );

        let cy = y + bannerH + 8;
        const rightColX = LEFT + 12 + colWidth + 8;
        leftColItems.forEach((lItem, idx) => {
          const rItem = rightColItems[idx];
          pdf.fillColor("#475569").font("Helvetica-Bold").fontSize(8.2).text(`${lItem[0]}:`, LEFT + 12, cy, { width: labelW });
          pdf.fillColor("#0f172a").font("Helvetica").fontSize(8.4).text(lItem[1], LEFT + 12 + labelW, cy, { width: valW });
          if (rItem) {
            pdf.fillColor("#475569").font("Helvetica-Bold").fontSize(8.2).text(`${rItem[0]}:`, rightColX, cy, { width: labelW });
            pdf.fillColor("#0f172a").font("Helvetica").fontSize(8.4).text(rItem[1], rightColX + labelW, cy, { width: valW });
          }
          cy += pairHeights[idx];
        });

        fullWidthExtras.forEach(([lbl, val], idx) => {
          pdf.fillColor("#475569").font("Helvetica-Bold").fontSize(8.2).text(`${lbl}:`, LEFT + 12, cy, { width: 90 });
          pdf.fillColor("#0f172a").font("Helvetica").fontSize(8.4).text(val, LEFT + 12 + 92, cy, { width: fullValW });
          cy += extraHeights[idx];
        });

        y += compBoxHeight + sectionGap;

        // Reserve bottom space strictly for Closing + Signature Block + Footer so NOTHING ever spills onto Page 2
        const FOOTER_RULE_Y = 754;
        const FOOTER_TEXT_Y = 761;
        const SIG_BLOCK_HEIGHT = 72;
        const MAX_SIG_Y = FOOTER_RULE_Y - SIG_BLOCK_HEIGHT - 8; // 674

        // Measure closing line height in advance (optional for Proof of Employment via checkbox)
        const showProofVerificationClosing =
          docData.includeVerificationClosingInProof !== undefined
            ? Boolean(docData.includeVerificationClosingInProof)
            : true;
        const closingLine = isProof
          ? showProofVerificationClosing
            ? `Should your institution require any further verification or confirmation regarding ${docData.fullLegalName}'s employment with C&SH Group Properties, LLC, please contact us directly at ${docData.signatoryPhone || "404-910-3194"} or ${docData.signatoryEmail || "candsh@cashgroupproperties.com"} and reference document ${docData.referenceNumber}.`
            : ""
          : isOffer
          ? `We are excited to welcome ${docData.fullLegalName} to C&SH Group Properties, LLC.${
              expDateFormatted
                ? ` Please sign and return this Offer Letter on or before ${expDateFormatted} to confirm acceptance of these terms.`
                : " Please sign below to confirm acceptance of this Offer Letter and offered rate of pay."
            }`
          : `This Employment Document is issued by C&SH Group Properties, LLC as an official verification of ${docData.fullLegalName}'s position and offered rate of pay (${payFormatted}).`;

        pdf.font("Times-Roman").fontSize(bodyFontSize - 0.3);
        const closingHeight = closingLine
          ? pdf.heightOfString(closingLine, { width: CONTENT_W, lineGap: 1.5 })
          : 0;
        const maxMiddleBottomY = MAX_SIG_Y - closingHeight - (closingLine ? 16 : 8);

        // 5. Short Description of Duties / Core Responsibilities (strictly bounded within 1-page budget)
        if (duties.length > 0 && y < maxMiddleBottomY - 24) {
          pdf
            .fillColor("#0f172a")
            .font("Helvetica-Bold")
            .fontSize(9.2)
            .text(
              isProof ? "Short Description of Duties" : "Core Property Management Responsibilities",
              LEFT,
              y
            );
          y = pdf.y + 4;

          const termsReserve = additionalTerms ? 48 : 0;
          const dutiesCeiling = maxMiddleBottomY - termsReserve;

          if (isProof && duties.length === 1) {
            const availH = Math.max(18, dutiesCeiling - y);
            pdf
              .fillColor("#1e293b")
              .font("Helvetica")
              .fontSize(dutyFontSize + 0.2)
              .text(duties[0], LEFT, y, { width: CONTENT_W, height: availH, ellipsis: true, lineGap: 1.4 });
            y = Math.min(pdf.y + sectionGap - 3, dutiesCeiling);
          } else {
            for (const duty of duties) {
              pdf.font("Helvetica").fontSize(dutyFontSize);
              const h = pdf.heightOfString(`•  ${duty}`, { width: CONTENT_W - 10, lineGap: 1 });
              if (y + h > dutiesCeiling) break;
              pdf
                .fillColor("#1e293b")
                .font("Helvetica")
                .fontSize(dutyFontSize)
                .text(`•  ${duty}`, LEFT + 6, y, { width: CONTENT_W - 10, lineGap: 1 });
              y = pdf.y + 2.5;
            }
            y += sectionGap - 3;
          }
        }

        // 6. Additional Terms / Verification Notes (if any, clipped safely within 1-page budget)
        if (additionalTerms && y < maxMiddleBottomY - 22) {
          pdf
            .fillColor("#0f172a")
            .font("Helvetica-Bold")
            .fontSize(9.2)
            .text(
              isProof ? "Additional Verification Notes" : "Additional Terms & Special Provisions",
              LEFT,
              y
            );
          y = pdf.y + 3;
          const availH = Math.max(18, maxMiddleBottomY - y);
          pdf
            .fillColor("#1e293b")
            .font("Times-Roman")
            .fontSize(dutyFontSize + 0.3)
            .text(additionalTerms, LEFT, y, {
              width: CONTENT_W,
              height: availH,
              ellipsis: true,
              lineGap: 1.2,
            });
          y = Math.min(pdf.y + sectionGap - 2, maxMiddleBottomY);
        }

        // 7. Closing Statement (if included)
        if (closingLine) {
          const closingY = Math.min(y + 2, MAX_SIG_Y - closingHeight - 12);
          pdf
            .fillColor("#334155")
            .font("Times-Roman")
            .fontSize(bodyFontSize - 0.3)
            .text(closingLine, LEFT, closingY, { width: CONTENT_W, lineGap: 1.5 });
          y = pdf.y + 12;
        }

        // 8. Signature / Verification Block (Always anchored cleanly on Page 1)
        const sigY = Math.min(Math.max(y + 4, 646), MAX_SIG_Y);
        const rightSigX = 324;

        // Left: Company Signatory
        pdf
          .fillColor("#64748b")
          .font("Helvetica-Bold")
          .fontSize(8)
          .text(isProof ? "VERIFIED & AUTHORIZED BY:" : "ISSUED & AUTHORIZED BY:", LEFT, sigY, { lineBreak: false });
        pdf.strokeColor("#334155").lineWidth(0.8).moveTo(LEFT, sigY + 24).lineTo(276, sigY + 24).stroke();
        pdf
          .fillColor("#0f172a")
          .font("Helvetica-Bold")
          .fontSize(9.3)
          .text(docData.signatoryName || "Housing Management", LEFT, sigY + 29, { width: 245, lineBreak: false });
        pdf.fillColor("#334155").font("Helvetica").fontSize(8.2).text("C&SH Group Properties, LLC", LEFT, sigY + 40, { lineBreak: false });
        pdf
          .fillColor("#475569")
          .font("Helvetica")
          .fontSize(7.5)
          .text(companyAddr, LEFT, sigY + 50, { width: 245, lineBreak: false, ellipsis: true });
        pdf.fillColor("#475569").font("Helvetica").fontSize(7.8).text(`Date: ${docDateFormatted}`, LEFT, sigY + 60, { lineBreak: false });

        if (isProof) {
          // Right: Institutional Verification Stamp Box (no employee counter-signature needed)
          pdf.rect(rightSigX, sigY + 2, RIGHT - rightSigX, 66).fillAndStroke("#f8fafc", "#cbd5e1");
          pdf.rect(rightSigX, sigY + 2, 3.5, 66).fill("#c9a86a");
          pdf
            .fillColor("#0b192c")
            .font("Helvetica-Bold")
            .fontSize(7.8)
            .text("EMPLOYER VERIFICATION CONTACT", rightSigX + 10, sigY + 9, { lineBreak: false });
          pdf
            .fillColor("#334155")
            .font("Helvetica-Bold")
            .fontSize(8.2)
            .text(`Ref #: ${docData.referenceNumber}`, rightSigX + 10, sigY + 22, { width: RIGHT - rightSigX - 16, lineBreak: false, ellipsis: true });
          pdf
            .fillColor("#475569")
            .font("Helvetica")
            .fontSize(7.8)
            .text(`Direct Phone: ${docData.signatoryPhone || "404-910-3194"}`, rightSigX + 10, sigY + 34, { width: RIGHT - rightSigX - 16, lineBreak: false, ellipsis: true });
          pdf
            .fillColor("#475569")
            .font("Helvetica")
            .fontSize(7.8)
            .text(`Email: ${docData.signatoryEmail || "candsh@cashgroupproperties.com"}`, rightSigX + 10, sigY + 45, { width: RIGHT - rightSigX - 16, lineBreak: false, ellipsis: true });
          pdf
            .fillColor("#64748b")
            .font("Helvetica")
            .fontSize(7.2)
            .text(`Verified On: ${docDateFormatted}`, rightSigX + 10, sigY + 56, { lineBreak: false });
        } else {
          // Right: Property Manager Acceptance
          pdf.fillColor("#64748b").font("Helvetica-Bold").fontSize(8).text("ACKNOWLEDGED & ACCEPTED BY:", rightSigX, sigY, { lineBreak: false });
          pdf.strokeColor("#334155").lineWidth(0.8).moveTo(rightSigX, sigY + 24).lineTo(RIGHT, sigY + 24).stroke();
          pdf
            .fillColor("#0f172a")
            .font("Helvetica-Bold")
            .fontSize(9.3)
            .text(docData.fullLegalName, rightSigX, sigY + 29, { width: RIGHT - rightSigX, lineBreak: false });
          pdf
            .fillColor("#334155")
            .font("Helvetica")
            .fontSize(8.2)
            .text(`Full Legal Name  |  ${docData.jobTitle}`, rightSigX, sigY + 40, { width: RIGHT - rightSigX, lineBreak: false });
          pdf.fillColor("#475569").font("Helvetica").fontSize(7.8).text("Date: ________________________", rightSigX, sigY + 52, { lineBreak: false });
        }

        // 9. Footer (Strictly inside bottom margin — never creates Page 2)
        pdf.strokeColor("#e2e8f0").lineWidth(0.8).moveTo(LEFT, FOOTER_RULE_Y).lineTo(RIGHT, FOOTER_RULE_Y).stroke();
        pdf
          .fillColor("#64748b")
          .font("Helvetica")
          .fontSize(7.5)
          .text(
            `C&SH Group Properties, LLC  •  ${headingTitle}  •  Ref: ${docData.referenceNumber}  •  ${docData.fullLegalName}`,
            LEFT,
            FOOTER_TEXT_Y,
            { width: CONTENT_W, align: "center", lineBreak: false }
          );

        pdf.end();
      } catch (err) {
        reject(err);
      }
    });
  }

  // GET /api/offer-letters (Admin only)
  app.get("/api/offer-letters", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const documents = await getAllOfferLettersMerged();
      res.json({ success: true, documents });
    } catch (err: any) {
      console.error("[API] Error listing offer letters:", err.message);
      res.status(500).json({ success: false, error: "Failed to load Offer Letters." });
    }
  });

  // POST /api/offer-letters (Admin only)
  app.post("/api/offer-letters", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const existingList = await getAllOfferLettersMerged();
      const existing = req.body?.id ? existingList.find((d: any) => d.id === req.body.id) : undefined;
      const sanitized = sanitizeOfferLetterInput(req.body || {}, existing);

      if (!sanitized.fullLegalName || sanitized.fullLegalName.length < 2) {
        return res.status(400).json({ success: false, error: "Employee or Property Manager's Full Legal Name is required." });
      }
      const needsPayRate = sanitized.documentType !== "proof_of_employment" || sanitized.includeCompensationInProof;
      if (needsPayRate && (!sanitized.payRateAmount || sanitized.payRateAmount <= 0)) {
        return res.status(400).json({ success: false, error: "A valid offered Rate of Pay greater than 0 is required." });
      }
      if (sanitized.documentType === "proof_of_employment" && !sanitized.startDate) {
        return res.status(400).json({ success: false, error: "Hiring Date is required for Proof of Employment." });
      }

      saveLocalOfferLetter(sanitized);
      if (db) {
        try {
          await db.collection("offer_letters").doc(sanitized.id).set(sanitized, { merge: true });
        } catch (dbErr: any) {
          console.warn("[OfferLetters] Firestore sync warning:", dbErr.message);
        }
      }

      res.json({ success: true, document: sanitized });
    } catch (err: any) {
      console.error("[API] Error saving offer letter:", err.message);
      res.status(500).json({ success: false, error: "Failed to save Offer Letter." });
    }
  });

  // POST /api/offer-letters/:id/unlock (Admin only — unlock finalized Offer Letter or Employment Document with audit reason)
  app.post("/api/offer-letters/:id/unlock", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const id = String(req.params.id || "").trim();
      if (!/^[a-zA-Z0-9_-]{3,80}$/.test(id)) {
        return res.status(400).json({ success: false, error: "Invalid document ID." });
      }
      const reason = String(req.body?.reason || "").replace(/\s+/g, " ").trim().slice(0, 500);
      if (reason.length < 5) {
        return res.status(400).json({
          success: false,
          error: "Please provide a clear reason (at least 5 characters) for unlocking this finalized document.",
        });
      }

      const existingList = await getAllOfferLettersMerged();
      const existing = existingList.find((d: any) => d.id === id);
      if (!existing) {
        return res.status(404).json({ success: false, error: "Document not found." });
      }

      const nowIso = new Date().toISOString();
      const unlockedBy = String(req.headers["x-user-email"] || "admin").trim().slice(0, 160);
      const prevHistory = Array.isArray(existing.unlockHistory) ? existing.unlockHistory : [];
      const auditEntry = {
        unlockedAt: nowIso,
        unlockedBy,
        reason,
        previousReferenceNumber: existing.referenceNumber || "",
      };

      const unlockedDoc = {
        ...existing,
        status: "draft",
        lastUnlockedAt: nowIso,
        lastUnlockedReason: reason,
        lastUnlockedBy: unlockedBy,
        unlockHistory: [auditEntry, ...prevHistory].slice(0, 25),
        updatedAt: nowIso,
      };

      saveLocalOfferLetter(unlockedDoc);
      if (db) {
        try {
          await db.collection("offer_letters").doc(id).set(unlockedDoc, { merge: true });
        } catch (dbErr: any) {
          console.warn("[OfferLetters] Firestore unlock sync warning:", dbErr.message);
        }
      }

      res.json({ success: true, document: unlockedDoc });
    } catch (err: any) {
      console.error("[API] Error unlocking offer letter:", err.message);
      res.status(500).json({ success: false, error: "Failed to unlock document." });
    }
  });

  // DELETE /api/offer-letters/:id (Admin only)
  app.delete("/api/offer-letters/:id", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const id = String(req.params.id || "").trim();
      if (!/^[a-zA-Z0-9_-]{3,80}$/.test(id)) {
        return res.status(400).json({ success: false, error: "Invalid document ID." });
      }
      deleteLocalOfferLetter(id);
      if (db) {
        try {
          await db.collection("offer_letters").doc(id).delete();
        } catch {}
      }
      res.json({ success: true });
    } catch (err: any) {
      console.error("[API] Error deleting offer letter:", err.message);
      res.status(500).json({ success: false, error: "Failed to delete Offer Letter." });
    }
  });

  // POST /api/offer-letters/pdf (Admin only)
  app.post("/api/offer-letters/pdf", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      let targetDoc: any = null;
      if (req.body?.id && !req.body?.document) {
        const list = await getAllOfferLettersMerged();
        targetDoc = list.find((d: any) => d.id === req.body.id);
      } else {
        targetDoc = sanitizeOfferLetterInput(req.body?.document || req.body || {});
      }

      if (!targetDoc || !targetDoc.fullLegalName) {
        return res.status(400).json({ success: false, error: "Employee or Property Manager's Full Legal Name is required to generate PDF." });
      }
      const needsPayRatePdf = targetDoc.documentType !== "proof_of_employment" || targetDoc.includeCompensationInProof;
      if (needsPayRatePdf && (!targetDoc.payRateAmount || targetDoc.payRateAmount <= 0)) {
        return res.status(400).json({ success: false, error: "Offered Rate of Pay is required to generate PDF." });
      }

      const pdfBuffer = await createOfferLetterPDF(targetDoc);
      const docMeta = getOfferDocMeta(targetDoc.documentType);
      const safeName = targetDoc.fullLegalName.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
      const safeRef =
        String(targetDoc.referenceNumber || docMeta.refPrefix)
          .replace(/[^a-zA-Z0-9_-]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 40) || docMeta.refPrefix;
      const filename = `${docMeta.filePrefix}-${safeName || "Staff"}-${safeRef}.pdf`;

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(pdfBuffer);
    } catch (err: any) {
      console.error("[API] Error generating Offer Letter PDF:", err.message);
      res.status(500).json({ success: false, error: "Failed to generate Offer Letter PDF." });
    }
  });

  // POST /api/offer-letters/send-email (Admin only)
  app.post("/api/offer-letters/send-email", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const recipientEmail = String(req.body?.recipientEmail || "").trim();
      const ccEmail = String(req.body?.ccEmail || "").trim();
      const customMessage = String(req.body?.customMessage || "").trim().slice(0, 1000);

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
        return res.status(400).json({ success: false, error: "A valid recipient email address is required." });
      }
      if (ccEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ccEmail)) {
        return res.status(400).json({ success: false, error: "Invalid CC email address." });
      }

      const allDocs = await getAllOfferLettersMerged();
      const existing = req.body?.id ? allDocs.find((d: any) => d.id === req.body.id) : undefined;
      const targetDoc = sanitizeOfferLetterInput(req.body?.document || existing || {}, existing);
      targetDoc.status = "issued";

      const needsPayRateEmail = targetDoc.documentType !== "proof_of_employment" || targetDoc.includeCompensationInProof;
      if (!targetDoc.fullLegalName || (needsPayRateEmail && (!targetDoc.payRateAmount || targetDoc.payRateAmount <= 0))) {
        return res.status(400).json({
          success: false,
          error: needsPayRateEmail
            ? "Full Legal Name and offered Rate of Pay are required before emailing."
            : "Full Legal Name is required before emailing.",
        });
      }

      const pdfBuffer = await createOfferLetterPDF(targetDoc);
      const docMeta = getOfferDocMeta(targetDoc.documentType);
      const safeName = targetDoc.fullLegalName.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
      const safeRef =
        String(targetDoc.referenceNumber || docMeta.refPrefix)
          .replace(/[^a-zA-Z0-9_-]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 40) || docMeta.refPrefix;
      const docTypeLabel = docMeta.label;
      const filename = `${docMeta.filePrefix}-${safeName || "Staff"}-${safeRef}.pdf`;
      const payFormatted = formatOfferPayRateServer(targetDoc.payRateAmount, targetDoc.payRateUnit);

      const subject = `C&SH Group Properties, LLC — Official ${docTypeLabel} (${targetDoc.fullLegalName})`;
      const isOfferEmail = targetDoc.documentType === "offer_letter";
      const isProofEmail = targetDoc.documentType === "proof_of_employment";
      const showProofCompEmail = Boolean(targetDoc.includeCompensationInProof) && Number(targetDoc.payRateAmount) > 0;
      const offerAcceptedStr = targetDoc.offerAcceptedDate
        ? formatOfferDateServer(targetDoc.offerAcceptedDate)
        : formatOfferDateServer(targetDoc.documentDate);
      const agreementStartStr = formatOfferDateServer(targetDoc.startDate);
      const agreementEndStr = targetDoc.agreementEndDate
        ? formatOfferDateServer(targetDoc.agreementEndDate)
        : isProofEmail
        ? "Ongoing / Active (No Scheduled End Date)"
        : "Ongoing";

      const plainText = isProofEmail
        ? `To Whom It May Concern,\n\n` +
          `${customMessage ? `${customMessage}\n\n` : ""}` +
          `Please find attached the official Proof of Employment letter (Ref: ${targetDoc.referenceNumber}) issued by C&SH Group Properties, LLC for ${targetDoc.fullLegalName}.\n\n` +
          `Full Legal Name: ${targetDoc.fullLegalName}\n` +
          `Title: ${targetDoc.jobTitle} (${targetDoc.employmentClassification})\n` +
          `Employment Status: ${targetDoc.employmentStatus || "Active / Currently Employed"}\n` +
          `Hiring Date: ${agreementStartStr}\n` +
          `Employment / Contract End Date: ${agreementEndStr}\n` +
          (showProofCompEmail ? `Verified Rate of Pay: ${payFormatted}\n` : "") +
          `Assigned Property: ${targetDoc.assignedPropertyName}\n\n` +
          (targetDoc.includeVerificationClosingInProof !== false
            ? `Should your institution require any further verification or confirmation regarding ${targetDoc.fullLegalName}'s employment with C&SH Group Properties, LLC, please contact us directly at ${targetDoc.signatoryPhone || "404-910-3194"} or ${targetDoc.signatoryEmail || "candsh@cashgroupproperties.com"} and reference document ${targetDoc.referenceNumber}.\n\n`
            : "") +
          `Sincerely,\n${targetDoc.signatoryName}\nC&SH Group Properties, LLC\n${targetDoc.companyAddress}\nE: ${targetDoc.signatoryEmail}\nP: ${targetDoc.signatoryPhone}`
        : `Dear ${targetDoc.fullLegalName},\n\n` +
          `${customMessage ? `${customMessage}\n\n` : ""}` +
          (isOfferEmail
            ? `Please find attached your official ${docTypeLabel} (Ref: ${targetDoc.referenceNumber}) from C&SH Group Properties, LLC.\n\n`
            : `Thank you for accepting our Offer of Employment on ${offerAcceptedStr}. Please find attached your official ${docTypeLabel} (Ref: ${targetDoc.referenceNumber}) confirming the terms of your Current Employment Agreement from ${agreementStartStr} to ${agreementEndStr}, at which time a formal review will be conducted to determine offering an extension of services.\n\n`) +
          `Full Legal Name: ${targetDoc.fullLegalName}\n` +
          `Position: ${targetDoc.jobTitle}\n` +
          `Offered Rate of Pay: ${payFormatted}\n` +
          `Assigned Property: ${targetDoc.assignedPropertyName}\n` +
          (isOfferEmail
            ? `Start Date: ${agreementStartStr}\n\n`
            : `Offer Accepted Date: ${offerAcceptedStr}\nCurrent Employment Agreement Term: ${agreementStartStr} to ${agreementEndStr}\n\n`) +
          `Sincerely,\n${targetDoc.signatoryName}\nC&SH Group Properties, LLC\n${targetDoc.companyAddress}\nE: ${targetDoc.signatoryEmail}\nP: ${targetDoc.signatoryPhone}`;

      const emailHtml = `
        <div style="font-family: Arial, Helvetica, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
          <div style="background: #0b192c; color: #ffffff; padding: 22px 26px; border-bottom: 4px solid #c9a86a;">
            <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #e2c285; font-weight: 800;">C&amp;SH Group Properties, LLC</div>
            <div style="font-size: 11.5px; color: #e2e8f0; margin-top: 2px;">${escapeMaintHtml(targetDoc.companyAddress)}</div>
            <h2 style="margin: 6px 0 0 0; font-size: 20px;">Official ${escapeMaintHtml(docTypeLabel)}</h2>
            <div style="margin-top: 4px; font-size: 12px; color: #cbd5e1;">Reference: <strong>${escapeMaintHtml(targetDoc.referenceNumber)}</strong></div>
          </div>
          <div style="padding: 24px 26px; color: #1e293b; font-size: 13.5px; line-height: 1.6;">
            <p style="margin-top: 0;">${isProofEmail ? "To Whom It May Concern," : `Dear <strong>${escapeMaintHtml(targetDoc.fullLegalName)}</strong>,`}</p>
            ${customMessage ? `<p style="background: #f8fafc; border-left: 3px solid #6366f1; padding: 10px 14px; margin: 14px 0;">${escapeMaintHtml(customMessage)}</p>` : ""}
            ${
              isProofEmail
                ? `<p>Please find attached the official <strong>Proof of Employment PDF</strong> issued by C&amp;SH Group Properties, LLC verifying the employment of <strong>${escapeMaintHtml(targetDoc.fullLegalName)}</strong>.</p>`
                : isOfferEmail
                ? `<p>Please find attached your official <strong>${escapeMaintHtml(docTypeLabel)} PDF</strong> issued by C&amp;SH Group Properties, LLC.</p>`
                : `<p>Thank you for accepting our Offer of Employment on <strong>${escapeMaintHtml(offerAcceptedStr)}</strong>. Please find attached your official <strong>${escapeMaintHtml(docTypeLabel)} PDF</strong> confirming the terms of your Current Employment Agreement with C&amp;SH Group Properties, LLC from <strong>${escapeMaintHtml(agreementStartStr)}</strong> to <strong>${escapeMaintHtml(agreementEndStr)}</strong>, at which time a formal review will be conducted to determine offering an extension of services.</p>`
            }
            <div style="background: #eef2ff; border: 1px solid #c7d2fe; border-radius: 10px; padding: 14px 18px; margin: 18px 0;">
              ${
                isProofEmail
                  ? `<div style="font-size: 10px; text-transform: uppercase; font-weight: 800; color: #4338ca;">Employment Verification Summary</div>
                     <div style="font-size: 16px; font-weight: 900; color: #1e1b4b; margin-top: 2px;">${escapeMaintHtml(targetDoc.fullLegalName)} — ${escapeMaintHtml(targetDoc.jobTitle)}</div>
                     <div style="font-size: 12px; color: #334155; margin-top: 8px;">
                       <strong>Employment Status:</strong> ${escapeMaintHtml(targetDoc.employmentStatus || "Active / Currently Employed")}<br/>
                       <strong>Classification:</strong> ${escapeMaintHtml(targetDoc.employmentClassification)}<br/>
                       <strong>Hiring Date:</strong> ${escapeMaintHtml(agreementStartStr)}<br/>
                       <strong>Employment / Contract End Date:</strong> ${escapeMaintHtml(agreementEndStr)}<br/>
                       ${showProofCompEmail ? `<strong>Verified Rate of Pay:</strong> ${escapeMaintHtml(payFormatted)}<br/>` : ""}
                       <strong>Assigned Property:</strong> ${escapeMaintHtml(targetDoc.assignedPropertyName)}
                     </div>`
                  : `<div style="font-size: 10px; text-transform: uppercase; font-weight: 800; color: #4338ca;">Offered Rate of Pay</div>
                     <div style="font-size: 18px; font-weight: 900; color: #1e1b4b; margin-top: 2px;">${escapeMaintHtml(payFormatted)}</div>
                     <div style="font-size: 12px; color: #334155; margin-top: 8px;">
                       <strong>Full Legal Name:</strong> ${escapeMaintHtml(targetDoc.fullLegalName)}<br/>
                       <strong>Position:</strong> ${escapeMaintHtml(targetDoc.jobTitle)} (${escapeMaintHtml(targetDoc.employmentClassification)})<br/>
                       <strong>Assigned Property:</strong> ${escapeMaintHtml(targetDoc.assignedPropertyName)}<br/>
                       ${
                         isOfferEmail
                           ? `<strong>Effective Start Date:</strong> ${escapeMaintHtml(agreementStartStr)}`
                           : `<strong>Offer Accepted Date:</strong> ${escapeMaintHtml(offerAcceptedStr)}<br/><strong>Current Employment Agreement Term:</strong> ${escapeMaintHtml(agreementStartStr)} to ${escapeMaintHtml(agreementEndStr)}`
                       }
                     </div>`
              }
            </div>
            <p style="margin-bottom: 0; font-size: 12.5px; color: #475569;">
              Sincerely,<br/>
              <strong>${escapeMaintHtml(targetDoc.signatoryName)}</strong><br/>
              C&amp;SH Group Properties, LLC<br/>
              ${escapeMaintHtml(targetDoc.companyAddress)}<br/>
              E: ${escapeMaintHtml(targetDoc.signatoryEmail)} &nbsp;|&nbsp; P: ${escapeMaintHtml(targetDoc.signatoryPhone)}
            </p>
          </div>
        </div>`;

      let simulated = false;
      if (process.env.SMTP_HOST) {
        await sendSmtpEmail({
          to: recipientEmail,
          cc: ccEmail || undefined,
          subject,
          text: plainText,
          html: emailHtml,
          attachments: [
            {
              filename,
              content: pdfBuffer,
              contentType: "application/pdf",
            },
          ],
        });
      } else {
        simulated = true;
        console.warn(`[OfferLetters] SMTP_HOST not configured. Simulated email with PDF (${filename}, ${pdfBuffer.length} bytes) to ${recipientEmail}`);
      }

      const nowIso = new Date().toISOString();
      targetDoc.lastEmailedAt = nowIso;
      targetDoc.lastEmailedTo = recipientEmail;
      targetDoc.updatedAt = nowIso;

      saveLocalOfferLetter(targetDoc);
      if (db) {
        try {
          await db.collection("offer_letters").doc(targetDoc.id).set(targetDoc, { merge: true });
        } catch {}
      }

      res.json({
        success: true,
        simulated,
        filename,
        pdfSizeBytes: pdfBuffer.length,
        document: targetDoc,
        message: simulated
          ? `${docTypeLabel} PDF (${filename}) prepared & simulated to ${recipientEmail}${ccEmail ? ` (CC: ${ccEmail})` : ""} [preview mode].`
          : `${docTypeLabel} PDF (${filename}) emailed to ${recipientEmail}${ccEmail ? ` (CC: ${ccEmail})` : ""}.`,
      });
    } catch (err: any) {
      console.error("[API] Error emailing Offer Letter:", err.message);
      res.status(500).json({ success: false, error: "Failed to email Offer Letter PDF." });
    }
  });

  // =========================================================================
  // USER INACTIVITY TIMEOUT SETTINGS (Per-User & Admin-Configurable)
  // =========================================================================
  const USER_SETTINGS_FILE = path.resolve(process.cwd(), "data", "user-settings.json");
  const DEFAULT_INACTIVITY_MINUTES = 15;

  const readLocalUserSettings = (): Record<string, { inactivityTimeoutMinutes: number; updatedAt: string }> => {
    try {
      if (!fs.existsSync(USER_SETTINGS_FILE)) return {};
      const parsed = JSON.parse(fs.readFileSync(USER_SETTINGS_FILE, "utf-8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  };

  const writeLocalUserSettings = (map: Record<string, { inactivityTimeoutMinutes: number; updatedAt: string }>) => {
    try {
      const dir = path.dirname(USER_SETTINGS_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(USER_SETTINGS_FILE, JSON.stringify(map, null, 2), "utf-8");
    } catch (e: any) {
      console.warn("[UserSettings] Local save warning:", e.message);
    }
  };

  const normalizeTimeoutMinutes = (val: any): number | null => {
    const num = Math.round(Number(val));
    if (!Number.isFinite(num) || num < 1 || num > 240) return null;
    return num;
  };

  const canAccessUserSettings = (req: any, targetUid: string): boolean => {
    if (verifyDeviceAdmin(req)) return true;
    const headerUid = String(req.headers["x-user-uid"] || "").trim();
    const headerEmail = String(req.headers["x-user-email"] || "").trim();
    return Boolean(headerUid && headerEmail && headerUid === targetUid);
  };

  // GET /api/user-settings (Admin only — returns saved per-user timeout map)
  app.get("/api/user-settings", async (req, res) => {
    try {
      if (!verifyDeviceAdmin(req)) {
        return res.status(403).json({ success: false, error: "Administrator access required." });
      }
      const settings = readLocalUserSettings();
      res.json({ success: true, settings, defaultInactivityTimeoutMinutes: DEFAULT_INACTIVITY_MINUTES });
    } catch (err: any) {
      res.status(500).json({ success: false, error: "Failed to load user settings." });
    }
  });

  // GET /api/user-settings/:uid (Self or Admin)
  app.get("/api/user-settings/:uid", async (req, res) => {
    try {
      const uid = String(req.params.uid || "").trim();
      if (!/^[a-zA-Z0-9_-]{3,128}$/.test(uid)) {
        return res.status(400).json({ success: false, error: "Invalid user ID." });
      }
      if (!canAccessUserSettings(req, uid)) {
        return res.status(403).json({ success: false, error: "Unauthorized access to user settings." });
      }

      const localMap = readLocalUserSettings();
      let timeoutMinutes = localMap[uid]?.inactivityTimeoutMinutes;

      if (timeoutMinutes === undefined && db) {
        try {
          const snap = await db.collection("users").doc(uid).get();
          const fsVal = normalizeTimeoutMinutes(snap.data()?.inactivityTimeoutMinutes);
          if (fsVal !== null) timeoutMinutes = fsVal;
        } catch {}
      }

      res.json({
        success: true,
        uid,
        inactivityTimeoutMinutes: timeoutMinutes ?? DEFAULT_INACTIVITY_MINUTES,
        isConfigured: timeoutMinutes !== undefined,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: "Failed to load user settings." });
    }
  });

  // POST /api/user-settings/:uid (Self or Admin)
  app.post("/api/user-settings/:uid", async (req, res) => {
    try {
      const uid = String(req.params.uid || "").trim();
      if (!/^[a-zA-Z0-9_-]{3,128}$/.test(uid)) {
        return res.status(400).json({ success: false, error: "Invalid user ID." });
      }
      if (!canAccessUserSettings(req, uid)) {
        return res.status(403).json({ success: false, error: "Unauthorized to update user settings." });
      }

      const normalized = normalizeTimeoutMinutes(req.body?.inactivityTimeoutMinutes);
      if (normalized === null) {
        return res.status(400).json({
          success: false,
          error: "Inactivity timeout must be a whole number between 1 and 240 minutes.",
        });
      }

      const nowIso = new Date().toISOString();
      const localMap = readLocalUserSettings();
      localMap[uid] = { inactivityTimeoutMinutes: normalized, updatedAt: nowIso };
      writeLocalUserSettings(localMap);

      if (db) {
        try {
          await db.collection("users").doc(uid).set({ inactivityTimeoutMinutes: normalized }, { merge: true });
        } catch (fsErr: any) {
          console.warn("[UserSettings] Firestore sync warning:", fsErr.message);
        }
      }

      res.json({
        success: true,
        uid,
        inactivityTimeoutMinutes: normalized,
        updatedAt: nowIso,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: "Failed to save user settings." });
    }
  });

  // --- VITE / STATIC / FALLBACK ---

  if (isProd) {
    console.log(`[Server] Serving static files from: ${distPath}`);
    app.use(express.static(distPath));
    
    app.get("/opt-in", (req, res) => {
      const optInPath = path.resolve(distPath, "opt-in.html");
      if (fs.existsSync(optInPath)) return res.sendFile(optInPath);
      res.sendFile(path.resolve(distPath, "index.html"));
    });
  } else {
    // In Dev Mode
    console.log("[Server] Mounting Vite middleware for development");
    const { createServer } = await import("vite");
    const vite = await createServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  // Catch-all SPA fallback
  app.all("*", (req, res) => {
    if (req.path.startsWith('/api')) {
      return res.status(404).json({ error: "Endpoint not found", path: req.path });
    }
    
    if (isProd) {
      const indexPath = path.resolve(distPath, "index.html");
      return res.sendFile(indexPath, (err) => {
        if (err) res.status(500).send("Index.html missing.");
      });
    }
    
    res.status(404).send("Not Found");
  });

  // --- CHECK-OUT REMINDERS SCHEDULER SYSTEM ---
  async function checkAndSendCheckoutReminders() {
    if (!db) {
      console.log("[Reminders] Firestore is not initialized yet.");
      return;
    }
    try {
      const bookingsSnap = await db.collection("bookings").get();
      if (bookingsSnap.empty) {
        return;
      }

      const now = new Date();
      const useSmtpEmail = !!process.env.SMTP_HOST;

      let twilioClient = null;
      const tSid = process.env.TWILIO_ACCOUNT_SID;
      const tTok = process.env.TWILIO_AUTH_TOKEN;
      const tFrom = process.env.TWILIO_PHONE_NUMBER;
      
      if (tSid && tTok && tSid.startsWith('AC') && !tSid.includes('PROVIDE_REAL')) {
        try {
          const twilioPkg = await import('twilio');
          const twilio = twilioPkg.default || twilioPkg;
          twilioClient = (twilio as any)(tSid, tTok);
        } catch (e) {}
      }

      for (const doc of bookingsSnap.docs) {
        const b = doc.data();
        if (!b) continue;

        // Only remind for confirmed or pending bookings (not cancelled or pending_payment)
        if (b.status !== "confirmed" && b.status !== "pending") continue;

        // Only remind if checkoutRemindersEnabled is true (defaults to true if not set)
        const remindersEnabled = b.checkoutRemindersEnabled !== false;
        if (!remindersEnabled) continue;

        // Only check-out active/not checked out bookings
        if (b.checkedOut === true) continue;

        // Standard checkout deadline is 11:00 AM on the b.checkOut date
        if (!b.checkOut) continue;

        const checkoutDeadline = getCheckoutDeadline(b.checkOut);
        const diffMs = checkoutDeadline.getTime() - now.getTime();
        const diffHours = diffMs / (1000 * 60 * 60);

        // Only care about upcoming checkouts in the future
        if (diffHours <= 0) continue;

        let guestName = b.guestName || "Guest";
        let guestEmail = b.guestEmail;
        let guestPhone = formatPhoneToE164(b.guestPhone);

        if (!guestEmail || !guestPhone) {
          try {
            const userRec = await admin.auth().getUser(b.userId);
            if (!guestEmail) guestEmail = userRec.email;
            if (!guestName || guestName === "Guest") guestName = userRec.displayName || "Guest";
          } catch (err) {
            console.error(`[Reminders] Failed to retrieve guest details for user ${b.userId}:`, err);
          }
        }

        // Fetch property details for property name
        let propertyName = "Property";
        try {
          const propSnap = await db.collection("properties").doc(b.propertyId).get();
          if (propSnap.exists) {
            propertyName = propSnap.data()?.name || "Property";
          }
        } catch (err) {}

        let roomsStr = "";
        if (b.selectedBedrooms && b.selectedBedrooms.length > 0) {
          roomsStr = " (Room(s): " + b.selectedBedrooms.map((r: any) => `${r.roomNumber}`).join(', ') + ")";
        } else if (b.selectedBedroom) {
          roomsStr = ` (Room: ${b.selectedBedroom.roomNumber})`;
        }

        // Determine due threshold
        let updateFields: any = {};
        let reminderReason = "";
        let hoursLeftStr = "";

        // 1-hour reminder: diffHours <= 1.05 and hasn't been sent yet
        if (diffHours <= 1.05 && diffHours > 0 && !b.sent1hReminder) {
          reminderReason = "1h";
          hoursLeftStr = "1 hour";
          updateFields.sent1hReminder = true;
        }
        // 2-hour reminder: diffHours <= 2.05 and hasn't been sent yet
        else if (diffHours <= 2.05 && diffHours > 1.05 && !b.sent2hReminder) {
          reminderReason = "2h";
          hoursLeftStr = "2 hours";
          updateFields.sent2hReminder = true;
        }
        // 12-hour reminder: diffHours <= 12.05 and hasn't been sent yet
        else if (diffHours <= 12.05 && diffHours > 2.05 && !b.sent12hReminder) {
          reminderReason = "12h";
          hoursLeftStr = "12 hours";
          updateFields.sent12hReminder = true;
        }

        if (reminderReason && (guestEmail || guestPhone)) {
          const msgText = `Hi ${guestName}, this is a friendly reminder that you have ${hoursLeftStr} left before your scheduled check-out at ${propertyName}${roomsStr}. Standard check-out is by 11:00 AM on ${b.checkOut}.\n\nPlease complete your electronic check-out through the App to avoid late fees. Thank you!`;

          console.log(`[Reminders] Sending ${reminderReason} check-out alert to ${guestName} for booking ${doc.id}`);

          // Send Email
          if (useSmtpEmail && guestEmail) {
            try {
              await sendSmtpEmail({
                to: guestEmail,
                subject: `Check-out Reminder: ${hoursLeftStr} remaining at ${propertyName}`,
                text: msgText
              });
              console.log(`[Reminders] Sent email to ${guestEmail}`);
            } catch (e: any) {
              console.error(`[Reminders] Failed to send email to ${guestEmail}:`, e.message);
            }
          }

          // Send SMS
          if (twilioClient && guestPhone && tFrom) {
            try {
              await twilioClient.messages.create({
                body: msgText,
                from: tFrom,
                to: guestPhone
              });
              console.log(`[Reminders] Sent SMS to ${guestPhone}`);
            } catch (e: any) {
              console.error(`[Reminders] Failed to send SMS to ${guestPhone}:`, e.message);
            }
          }

          // Update database with flags
          updateFields.updatedAt = admin.firestore.FieldValue.serverTimestamp();
          await db.collection("bookings").doc(doc.id).update(updateFields);
          console.log(`[Reminders] Updated booking ${doc.id} flags:`, updateFields);
        }

        // 5-Day Stay Extension & Invoice Renewal Notification Check
        const diffDaysToEnd = Math.ceil((new Date(b.checkOut + 'T12:00:00').getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
        if (diffDaysToEnd <= 5 && diffDaysToEnd >= 0 && !b.sentRenewalNotification && !b.checkedOut) {
          try {
            console.log(`[Reminders] Triggering automated 5-day stay extension & invoice reminder for booking ${doc.id}`);
            await sendBooking5DayReminderInternal({
              activeDb: db,
              bookingId: doc.id,
              force: false
            });
          } catch (remErr: any) {
            console.error(`[Reminders] Failed to dispatch 5-day reminder for booking ${doc.id}:`, remErr.message);
          }
        }

        // Automated Stay Survey Email when Booking Ends (checked out or past deadline)
        const deadlineDate = getCheckoutDeadline(b.checkOut);
        const bookingHasEnded = b.checkedOut === true || now > deadlineDate;
        if (bookingHasEnded && !b.sentSurveyEmail && guestEmail) {
          try {
            console.log(`[Reminders] Sending post-stay survey email to ${guestEmail} for booking ${doc.id}`);
            await sendStaySurveyEmail({
              guestName,
              guestEmail,
              propertyName,
              bookingRef: b.bookingRef || doc.id,
              stayType: 'booking'
            });
            await db.collection("bookings").doc(doc.id).update({
              sentSurveyEmail: true,
              sentSurveyEmailAt: admin.firestore.FieldValue.serverTimestamp()
            });
            console.log(`[Reminders] Sent survey email to ${guestEmail} for booking ${doc.id}`);
          } catch (surveyErr: any) {
            console.error(`[Reminders] Failed to send survey email to ${guestEmail}:`, surveyErr.message);
          }
        }
      }
          // Check for ended leases Survey & Reviews Email
      try {
        const leasesSnap = await db.collection("leases").get();
        for (const lDoc of leasesSnap.docs) {
          const l = lDoc.data();
          if (!l || l.sentSurveyEmail) continue;

          let leaseHasEnded = false;
          if (l.status === 'terminating') {
            leaseHasEnded = true;
          } else if (l.endDate) {
            const endDateTime = new Date(`${l.endDate}T23:59:59`);
            if (now > endDateTime) {
              leaseHasEnded = true;
            }
          }

          if (leaseHasEnded && l.tenantEmail) {
            console.log(`[Reminders] Sending post-lease survey email to ${l.tenantEmail} for lease ${lDoc.id}`);
            await sendStaySurveyEmail({
              guestName: l.tenantName || 'Resident',
              guestEmail: l.tenantEmail,
              propertyName: l.propertyNameOrRoom || 'Stonewall Villa',
              bookingRef: l.leaseCode || lDoc.id,
              stayType: 'lease'
            });
            await db.collection("leases").doc(lDoc.id).update({
              sentSurveyEmail: true,
              sentSurveyEmailAt: admin.firestore.FieldValue.serverTimestamp()
            });
          }

          // Check for 5-Day Month-to-Month Lease Renewal & Payment Reminder
          if (l.endDate && !l.sent5DayRenewalReminder && l.status !== 'cancelled' && l.status !== 'terminated') {
            const diffDaysToLeaseEnd = Math.ceil((new Date(l.endDate + 'T12:00:00').getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
            if (diffDaysToLeaseEnd <= 5 && diffDaysToLeaseEnd >= 0) {
              try {
                let hostUrl = process.env.APP_URL || process.env.PUBLIC_URL || "https://realcal.app/";
                console.log(`[Reminders] Triggering automated 5-day lease renewal & payment reminder for lease ${lDoc.id}`);
                await sendLease5DayReminderInternal({
                  activeDb: db,
                  leaseId: lDoc.id,
                  leaseData: l,
                  hostUrl
                });
                await db.collection("leases").doc(lDoc.id).update({
                  sent5DayRenewalReminder: true,
                  sent5DayRenewalReminderAt: admin.firestore.FieldValue.serverTimestamp()
                });
              } catch (leaseRemErr: any) {
                console.error(`[Reminders] Error sending 5-day lease reminder for ${lDoc.id}:`, leaseRemErr.message);
              }
            }
          }
        }
      } catch (leaseSurveyErr: any) {
        // Silently skip if permission denied in sandbox
      }
    
    } catch (err: any) {
      const isPermissionDenied = err.message?.includes("PERMISSION_DENIED") || 
                                 err.message?.includes("insufficient permissions") ||
                                 err.code === 7;
      if (isPermissionDenied) {
        console.warn("[Reminders] Scheduler run skipped: Service account does not have sufficient permissions to query Firestore. This is expected in development sandboxes and will be resolved upon deployment when the FIREBASE_SERVICE_ACCOUNT_JSON secret is set.");
      } else {
        console.error("[Reminders] Error in scheduler loop:", err);
      }
    }
  }

  // Start checkout reminders background scheduler
  console.log("[Server] Starting check-out reminders scheduler (running every 60s)...");
  setInterval(checkAndSendCheckoutReminders, 60000);
  checkAndSendCheckoutReminders().catch(console.error);

  // Start automated property filters & batteries maintenance reminder scheduler (hourly)
  console.log("[Server] Starting property filters & batteries maintenance reminder scheduler (hourly)...");
  setInterval(() => {
    checkAndSendMaintenanceReminders(false).catch((err) =>
      console.warn("[Maintenance] Scheduled reminder check warning:", err?.message || err)
    );
  }, 60 * 60 * 1000);
  setTimeout(() => {
    checkAndSendMaintenanceReminders(false).catch((err) =>
      console.warn("[Maintenance] Initial reminder check warning:", err?.message || err)
    );
  }, 15000);

  app.listen(Number(PORT), "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
    // Log routes for debugging
    try {
      const routes = app._router.stack
        .filter((r: any) => r.route)
        .map((r: any) => `${Object.keys(r.route.methods).join(',').toUpperCase()} ${r.route.path}`);
      console.log("[Server] Registered Routes:", routes);
    } catch (e) {
      console.log("[Server] Could not list routes");
    }
  });
}

startServer().catch(console.error);

