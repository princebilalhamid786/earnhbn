import admin from "firebase-admin";
import crypto from "crypto";

function getServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT missing");
  const account = JSON.parse(raw);
  if (account.private_key) {
    account.private_key = account.private_key.replace(/\\n/g, "\n");
  }
  return account;
}

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(getServiceAccount()),
    databaseURL: process.env.FIREBASE_DB_URL
  });
}

const db = admin.database();

function safeKey(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).send("Method not allowed");
  }

  try {
    const params = {
      ...(req.query || {}),
      ...(req.body && typeof req.body === "object" ? req.body : {})
    };

    const userId = String(params.subId || "").trim();
    const transId = String(params.transId || "").trim();
    const rewardRaw = String(params.reward ?? "").trim();
    const signature = String(params.signature || "").trim().toLowerCase();
    const secret = process.env.CCVXUA_SECRET_KEY;

    if (!secret) return res.status(500).send("CCVXUA_SECRET_KEY missing");
    if (!userId || !transId || !rewardRaw || !signature) {
      return res.status(400).send("Missing subId, transId, reward, or signature");
    }
    if (!/^[A-Za-z0-9_-]+$/.test(userId)) {
      return res.status(400).send("Invalid subId");
    }

    const expected = crypto
      .createHash("md5")
      .update(userId + transId + rewardRaw + secret)
      .digest("hex");
    if (signature !== expected) {
      return res.status(403).send("Invalid signature");
    }

    // koi rounding nahi: jitna reward aaye utna hi
    let credit = Number(rewardRaw);
    if (!Number.isFinite(credit) || credit === 0 || Math.abs(credit) > 100000) {
      return res.status(400).send("Invalid reward");
    }
    // status 2 = chargeback (reward wapas)
    if (String(params.status) === "2") credit = -Math.abs(credit);

    const txnKey = safeKey(`ccvxua:${transId}:${credit < 0 ? "chargeback" : "credit"}`);
    const txnRef = db.ref(`postback_logs/${txnKey}`);

    const userSnap = await db.ref(`users/${userId}`).get();
    if (!userSnap.exists()) return res.status(404).send("User not found");

    const reservation = await txnRef.transaction((existing) => {
      if (existing !== null) return;
      return {
        network: "ccvxua",
        click_id: transId,
        user_id: userId,
        payout: credit,
        status: "processing",
        createdAt: admin.database.ServerValue.TIMESTAMP
      };
    });
    if (!reservation.committed) {
      return res.status(200).send("ok");
    }

    try {
      await db.ref().update({
        [`users/${userId}/balanceBHN`]: admin.database.ServerValue.increment(credit),
        [`users/${userId}/lastEarningAt`]: admin.database.ServerValue.TIMESTAMP,
        [`postback_logs/${txnKey}/status`]: "success"
      });
    } catch (e) {
      await txnRef.remove();
      throw e;
    }

    return res.status(200).send("ok");
  } catch (error) {
    console.error("ccvxua postback error:", error);
    return res.status(500).send("Internal error");
  }
}
