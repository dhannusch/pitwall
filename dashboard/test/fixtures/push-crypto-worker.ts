import { encrypt, encode, generateSigningKey, pushRequest } from "../../src/push/crypto.ts";

export default {
  async fetch(): Promise<Response> {
    const subscription = { endpoint: "https://web.push.apple.com/test", keys: {
      p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg",
    } };
    let stage = "encrypt";
    try {
      const encrypted = await encrypt("native runtime check", subscription);
      stage = "signing";
      const key = await generateSigningKey();
      stage = "request";
      const request = await pushRequest(subscription, { id: "test", title: "Test", body: "Test", url: "/" }, key, "https://pitwall.example");
      return Response.json({ encrypted: encode(encrypted).length, authorization: request.headers.get("authorization")?.startsWith("vapid "), redirect: request.redirect, stage: "ok" });
    } catch (error) { return Response.json({ stage, error: error instanceof Error ? error.message : String(error) }, { status: 500 }); }
  },
};
