import { describe, expect, test } from "bun:test";
import { createAccountIdentityLoader } from "../profile-service.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(next => { resolve = next; });
  return { promise, resolve };
}

describe("account profile security", () => {
  test("does not let stale account loads replace the current cache", async () => {
    const first = deferred<{ displayName: string }>();
    const second = deferred<{ displayName: string }>();
    let calls = 0;
    const loader = createAccountIdentityLoader(async () => (++calls === 1 ? first.promise : second.promise), 60_000);

    const oldRequest = loader.get();
    loader.invalidate();
    const currentRequest = loader.get();
    second.resolve({ displayName: "Current" });
    expect(await currentRequest).toEqual({ displayName: "Current" });
    first.resolve({ displayName: "Old" });
    expect(await oldRequest).toEqual({ displayName: "Old" });
    expect(await loader.get()).toEqual({ displayName: "Current" });
  });
});
