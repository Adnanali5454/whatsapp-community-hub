/**
 * Development only: fills the database with INVENTED data (a connected number, groups, 30 days of sent posts with results, upcoming posts)
 * so the dashboard, calendar and analytics can be previewed without a phone. Refuses to run when NODE_ENV=production.
 *   npx tsx --env-file=.env scripts/seed-demo.ts
 */
import { addDaysYmd, zonedToUtc } from "../src/shared/time";
import { closeDb, db } from "../src/server/db";
import { accounts, groupDaily, groups, posts, users } from "../src/server/db/schema";

if (process.env.NODE_ENV === "production") { console.error("Refusing to seed demo data in production."); process.exit(1); }
const tz = "Asia/Kolkata";
const [owner] = await db().select().from(users).limit(1);
if (!owner) { console.error("Create the owner first (open the app and complete setup)."); process.exit(1); }

const [acc] = await db().insert(accounts).values({ label: "Events phone (demo)", ownerId: owner.id, status: "connected", phone: "919800000000", wantConnected: true, lastSeenAt: new Date(), linkedAt: new Date(Date.now() - 20 * 86_400_000), groupsSyncedAt: new Date() }).returning();
const names: Array<[string, number, string]> = [["Announcements", 1240, "community_announce"], ["Bangalore Meetups", 860, "group"], ["Volunteers", 215, "group"], ["Mumbai Events", 540, "group"], ["Speakers circle", 64, "group"], ["Weekend picnics", 132, "group"]];
const gs = [];
for (const [name, size, kind] of names) {
  const [g] = await db().insert(groups).values({ accountId: acc.id, jid: `${name.replace(/\W/g, "").toLowerCase()}@g.us`, name, size, kind: kind as "group", iAmAdmin: true, postingEnabled: true, tags: name.includes("meet") || name.includes("Mumbai") ? ["city"] : [] }).returning();
  gs.push(g);
  for (let d = 30; d >= 0; d--) {
    const day = addDaysYmd(new Date().toISOString().slice(0, 10), -d);
    await db().insert(groupDaily).values({ groupId: g.id, day, size: Math.round(size * (0.9 + (30 - d) * 0.0033)), joins: Math.round(Math.random() * 6), leaves: Math.round(Math.random() * 3), messages: Math.round(Math.random() * 60), reactions: Math.round(Math.random() * 20), repliesToUs: Math.round(Math.random() * 5) }).onConflictDoNothing();
  }
}
const texts = ["Join us this Saturday for the monthly meetup. Doors open at 6pm, bring a friend.", "Quick tip: arrive 15 minutes early to skip the registration queue.", "Volunteers needed for the stall next week. Reply here if you can help.", "Photos from last night are up. Tag yourself and share your favourite.", "Reminder: the early bird price ends tomorrow.", "Which day works best for the next workshop?"];
const today = new Date().toISOString().slice(0, 10);
let n = 0;
for (let d = 30; d >= 1; d--) {
  const ymd = addDaysYmd(today, -d);
  for (const hour of [10, 18]) {
    if (Math.random() < 0.3) continue;
    const g = gs[(n * 7 + d) % gs.length];
    const at = zonedToUtc(ymd, `${String(hour).padStart(2, "0")}:${["00", "15", "30"][n % 3]}`, tz);
    const roll = Math.random();
    const status = roll < 0.88 ? "sent" : roll < 0.95 ? "failed" : "missed";
    const kind = n % 6 === 5 ? "poll" : "text";
    await db().insert(posts).values({
      accountId: acc.id, groupId: g.id, kind, body: texts[n % texts.length] + ` (${n})`, pollOptions: kind === "poll" ? ["Saturday", "Sunday"] : [], sendAt: at, sentAt: status === "sent" ? at : null, status: status as "sent",
      delivery: status === "sent" ? ["Read", "Read", "Delivered", "Accepted by WhatsApp"][n % 4] : "", error: status === "failed" ? "WhatsApp refused the message (error 420)." : status === "missed" ? "Not sent: it was too late when the worker could send it." : "",
      reactions: status === "sent" ? Math.round(Math.random() * (hour === 18 ? 14 : 6)) : 0, replies: status === "sent" ? Math.round(Math.random() * (hour === 18 ? 6 : 2)) : 0, pollVotes: kind === "poll" && status === "sent" ? { Saturday: 31, Sunday: 12 } : {}, createdBy: owner.id,
    });
    n++;
  }
}
for (let d = 0; d < 50; d++) {
  const ymd = addDaysYmd(today, d + 1);
  const g = gs[d % gs.length];
  await db().insert(posts).values({ accountId: acc.id, groupId: g.id, kind: "text", body: texts[d % texts.length] + ` (planned ${d})`, sendAt: zonedToUtc(ymd, d % 2 ? "18:00" : "10:00", tz), status: d < 40 ? "scheduled" : "draft", aiDrafted: d % 5 === 0, createdBy: owner.id });
}
console.log(`Demo data added: ${n} past posts and 50 upcoming for ${acc.label}.`);
await closeDb();
