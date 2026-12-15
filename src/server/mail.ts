import nodemailer from "nodemailer";
import { getSetting } from "./settings";

export async function mailConfigured(): Promise<boolean> {
  return !!(await getSetting<string>("smtp_host")) && !!(await getSetting<string>("smtp_from"));
}

export async function sendEmail(to: string | string[], subject: string, text: string): Promise<void> {
  const host = await getSetting<string>("smtp_host");
  const from = await getSetting<string>("smtp_from");
  if (!host || !from) throw new Error("Email is not set up (mail server and From address are needed).");
  const user = await getSetting<string>("smtp_user");
  const pass = await getSetting<string>("smtp_password");
  const transport = nodemailer.createTransport({
    host, port: await getSetting<number>("smtp_port"), secure: await getSetting<boolean>("smtp_secure"),
    ...(user ? { auth: { user, pass } } : {}), connectionTimeout: 10_000, socketTimeout: 15_000,
  });
  await transport.sendMail({ from, to, subject, text });
}

/** Alert the people listed in Settings > Email, when alerts are switched on. Never throws. */
export async function alertAdmins(subject: string, text: string): Promise<void> {
  try {
    if (!(await getSetting<boolean>("notify_failures"))) return;
    const to = (await getSetting<string>("notify_to")).split(",").map((x) => x.trim()).filter(Boolean);
    if (!to.length || !(await mailConfigured())) return;
    const app = await getSetting<string>("app_name");
    await sendEmail(to, `${app}: ${subject}`, text);
  } catch (e) {
    console.error("[mail] alert failed:", (e as Error).message);
  }
}
