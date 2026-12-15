import { describe, expect, test } from "bun:test";
import { Semaphore } from "../src/semaphore.js";

describe("Semaphore", () => {
  test("hands out slots in call order and never more than its size", async () => {
    const semaphore = new Semaphore(1);
    const order: string[] = [];
    const first = await semaphore.acquire();
    const second = semaphore.acquire().then((release) => {
      order.push("second");
      return release;
    });
    const third = semaphore.acquire().then((release) => {
      order.push("third");
      return release;
    });
    expect(semaphore.free).toBe(0);
    first();
    (await second)();
    (await third)();
    expect(order).toEqual(["second", "third"]);
    expect(semaphore.free).toBe(1);
  });

  test("a waiter that aborts leaves the queue", async () => {
    const semaphore = new Semaphore(1);
    const held = await semaphore.acquire();
    const controller = new AbortController();
    const waiting = semaphore.acquire(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toThrow("cancelled while waiting");
    held();
    expect(semaphore.free).toBe(1);
  });

  test("releasing twice frees one slot", async () => {
    const semaphore = new Semaphore(2);
    const release = await semaphore.acquire();
    release();
    release();
    expect(semaphore.free).toBe(2);
  });

  test("rejects a non-positive size", () => {
    expect(() => new Semaphore(0)).toThrow("positive integer");
  });
});
