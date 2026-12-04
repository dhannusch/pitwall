import { PushNotification, PushSubscription } from "@pitwall/protocol";

const utf8 = new TextEncoder();
export const decode = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
export const encode = (bytes: ArrayBuffer | Uint8Array): string => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const join = (...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0; for (const a of arrays) { bytes.set(a, at); at += a.length; } return bytes;
};
const buffer = (bytes: Uint8Array): ArrayBuffer => new Uint8Array(bytes).buffer;

type Key = Awaited<ReturnType<typeof crypto.subtle.importKey>>;
type KeyPair = { publicKey: Key; privateKey: Key };
export type PrivateJwk = { kty: string; crv?: string; x?: string; y?: string; d?: string; ext?: boolean; key_ops?: string[]; alg?: string };
export type SigningKey = { publicKey: string; privateKey: PrivateJwk };
export async function generateSigningKey(): Promise<SigningKey> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as KeyPair;
  return { publicKey: encode(await crypto.subtle.exportKey("raw", pair.publicKey) as ArrayBuffer), privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey) as PrivateJwk };
}

async function hkdf(input: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", buffer(input), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: buffer(salt), info: buffer(info) }, key, length * 8));
}

/** RFC 8291 / RFC 8188 single-record encryption. Optional inputs allow checking published vectors. */
export async function encrypt(payload: string, subscription: PushSubscription, inputs?: { salt: Uint8Array; privateKey: PrivateJwk; publicKey: Uint8Array }): Promise<ArrayBuffer> {
  const ua = decode(subscription.keys.p256dh);
  const peer = await crypto.subtle.importKey("raw", ua.buffer, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const generated = inputs ? undefined : await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as KeyPair;
  const privateKey = inputs ? await crypto.subtle.importKey("jwk", inputs.privateKey, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]) : generated!.privateKey;
  const publicKey = inputs?.publicKey ?? new Uint8Array(await crypto.subtle.exportKey("raw", generated!.publicKey) as ArrayBuffer);
  const salt = inputs?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const agreement = { name: "ECDH", public: peer };
  const shared = new Uint8Array(await crypto.subtle.deriveBits(agreement, privateKey, 256));
  const ikm = await hkdf(shared, decode(subscription.keys.auth), join(utf8.encode("WebPush: info\0"), ua, publicKey), 32);
  const cek = await hkdf(ikm, salt, utf8.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(ikm, salt, utf8.encode("Content-Encoding: nonce\0"), 12);
  const plaintext = utf8.encode(payload);
  if (plaintext.length > 3993) throw new Error("Push payload too large");
  const aes = await crypto.subtle.importKey("raw", cek.buffer, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce.buffer, tagLength: 128 }, aes, join(plaintext, new Uint8Array([2]))));
  const recordSize = new Uint8Array(4); new DataView(recordSize.buffer).setUint32(0, 4096);
  return join(salt, recordSize, new Uint8Array([65]), publicKey, ciphertext).buffer;
}

/** RFC 8292 VAPID. Signatures returned by Web Crypto are raw ES256 r||s bytes. */
export async function authorization(endpoint: string, signing: SigningKey, subject: string, now = Date.now()): Promise<string> {
  const header = encode(utf8.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = encode(utf8.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 3600, sub: subject })));
  const unsigned = `${header}.${claims}`;
  const key = await crypto.subtle.importKey("jwk", signing.privateKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8.encode(unsigned));
  return `vapid t=${unsigned}.${encode(signature)}, k=${signing.publicKey}`;
}

export async function pushRequest(rawSubscription: unknown, rawNotification: unknown, signing: SigningKey, subject: string): Promise<Request> {
  const subscription = PushSubscription.parse(rawSubscription);
  const payload = PushNotification.parse(rawNotification);
  return new Request(subscription.endpoint, { method: "POST", redirect: "manual", headers: {
    authorization: await authorization(subscription.endpoint, signing, subject), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", TTL: "3600", urgency: "normal",
  }, body: await encrypt(JSON.stringify(payload), subscription) });
}
