import test from "node:test";
import assert from "node:assert/strict";
import {
  deserializeValue,
  deserializeValueAsync,
  hasUnserializableSentinel,
  serializeValue
} from "../../src/shared/idbSerializer.js";

test("serializeValue & deserializeValue round-trip complex structured clone types", async () => {
  const sampleDate = new Date("2026-06-15T12:34:56.789Z");
  const sampleRegex = /^muse_[a-z]+$/gi;
  const sampleBytes = new Uint8Array([10, 20, 30, 255, 0, 42]);
  const sampleFloat = new Float64Array([3.14159, -0.5]);
  const sampleBuffer = new Uint8Array([7, 8, 9]).buffer;
  const sampleMap = new Map<unknown, unknown>([
    ["k1", sampleDate],
    [42, new Set(["x", "y"])]
  ]);
  const sampleBlob = new Blob(["hello muse"], { type: "text/plain" });

  const original = {
    str: "hello",
    num: 123.45,
    nanVal: NaN,
    infVal: Infinity,
    negInfVal: -Infinity,
    negZero: -0,
    undef: undefined,
    big: 9007199254740993123n,
    date: sampleDate,
    regex: sampleRegex,
    bytes: sampleBytes,
    floats: sampleFloat,
    buf: sampleBuffer,
    map: sampleMap,
    blob: sampleBlob,
    literalTagged: { __ssType: "customUserKey", nested: 1 }
  };

  const encoded = await serializeValue(original);
  // Ensure JSON safe
  const jsonRoundTrip = JSON.parse(JSON.stringify(encoded));
  const restored = deserializeValue(jsonRoundTrip) as typeof original;

  assert.equal(restored.str, "hello");
  assert.equal(restored.num, 123.45);
  assert.ok(Number.isNaN(restored.nanVal));
  assert.equal(restored.infVal, Infinity);
  assert.equal(restored.negInfVal, -Infinity);
  assert.ok(Object.is(restored.negZero, -0));
  assert.equal(restored.undef, undefined);
  assert.equal(restored.big, 9007199254740993123n);
  assert.ok(restored.date instanceof Date);
  assert.equal(restored.date.toISOString(), sampleDate.toISOString());
  assert.ok(restored.regex instanceof RegExp);
  assert.equal(restored.regex.source, sampleRegex.source);
  assert.equal(restored.regex.flags, sampleRegex.flags);
  assert.ok(restored.bytes instanceof Uint8Array);
  assert.deepEqual(Array.from(restored.bytes), [10, 20, 30, 255, 0, 42]);
  assert.ok(restored.floats instanceof Float64Array);
  assert.deepEqual(Array.from(restored.floats), [3.14159, -0.5]);
  assert.ok(restored.buf instanceof ArrayBuffer);
  assert.deepEqual(Array.from(new Uint8Array(restored.buf)), [7, 8, 9]);
  assert.ok(restored.map instanceof Map);
  assert.equal((restored.map.get("k1") as Date).toISOString(), sampleDate.toISOString());
  assert.deepEqual(Array.from(restored.map.get(42) as Set<string>), ["x", "y"]);
  assert.ok(restored.blob instanceof Blob);
  assert.equal(await restored.blob.text(), "hello muse");
  assert.deepEqual(restored.literalTagged, { __ssType: "customUserKey", nested: 1 });
});

test("serializeValue handles cyclic objects and non-serializable values safely", async () => {
  const cyclic: Record<string, unknown> = { name: "root" };
  cyclic.self = cyclic;

  const encodedCycle = await serializeValue(cyclic);
  const restored = deserializeValue(JSON.parse(JSON.stringify(encodedCycle))) as Record<
    string,
    unknown
  >;
  assert.equal(restored.name, "root");
  assert.equal(restored.self, null);

  const withFn = await serializeValue({ ok: true, fn: () => {} });
  assert.equal(hasUnserializableSentinel(withFn), true);
  assert.equal(hasUnserializableSentinel({ ok: true, list: [1, 2, 3] }), false);
});

test("extractable CryptoKey round-trips via serializeValue and deserializeValueAsync", async () => {
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
  const encoded = await serializeValue({ tokenKey: key });
  const restored = (await deserializeValueAsync(
    JSON.parse(JSON.stringify(encoded))
  )) as { tokenKey: CryptoKey };
  assert.ok(restored.tokenKey);
  assert.equal(restored.tokenKey.algorithm.name, "AES-GCM");
  assert.equal(restored.tokenKey.extractable, true);
});
