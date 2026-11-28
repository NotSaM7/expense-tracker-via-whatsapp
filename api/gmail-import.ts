import type { VercelRequest, VercelResponse } from "@vercel/node";
import { supabase } from "../lib/supabase.js";

import { formatConfirmationReply } from "../lib/format.js";
import { getAllAccountsWithTotal } from "../lib/accounts.js";
import { getCurrentBudgetSummary } from "../lib/ledger.js";
import { sendWhatsAppMessage } from "../lib/whatsapp.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).end();
  const secret = process.env.GMAIL_IMPORT_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).end();

  const { messageId, receivedAt, account, amount, type, category = null } = req.body || {};
  if ((category !== null && !["fashion", "food"].includes(category)) ||
      typeof messageId !== "string" || !/^[a-f0-9]{1,64}$/i.test(messageId) ||
      typeof receivedAt !== "string" || !Number.isFinite(Date.parse(receivedAt)) ||
      typeof account !== "string" || !account.trim() || account.length > 200 ||
      !Number.isFinite(amount) || amount <= 0 || !Number.isSafeInteger(Math.round(amount * 100)) ||
      Number(amount.toFixed(2)) !== amount || !["debit", "credit"].includes(type)) {
    return res.status(400).json({ error: "Invalid bank transaction" });
  }

  const procedure = req.body.source === "hdfc_card" ? "import_card_purchase" : "import_bank_email";
  const { data, error } = await (supabase as any).rpc(procedure, {
    p_message: messageId, p_received: receivedAt, p_account: account.trim(), p_amount: amount, p_type: type, p_category: category
  });
  if (error) return res.status(error.code === "P0002" ? 422 : 500).json({ error: "Bank import failed" });
  if (!data) return res.status(200).json({ imported: false });
  try {
    const recipient = process.env.MY_WHATSAPP_NUMBER?.split(",")[0]?.trim();
    if (!recipient) throw new Error("Missing tracker recipient");
    const [{ accounts, total }, budget] = await Promise.all([
      getAllAccountsWithTotal(), getCurrentBudgetSummary()
    ]);
    const reply = formatConfirmationReply({ amount, type, category }, total, accounts, budget, account);
    await sendWhatsAppMessage(recipient, reply + "\nLogged from Gmail");
    return res.status(200).json({ imported: true, notification: "submitted" });
  } catch {
    console.error("[gmail-import] WhatsApp confirmation failed after ledger commit");
    return res.status(200).json({ imported: true, notification: "failed" });
  }
}
