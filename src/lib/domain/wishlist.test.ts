import { describe, expect, it } from "vitest";
import { MAX_SAVED, parseSavedIds, toggleSaved } from "./wishlist";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

describe("parseSavedIds", () => {
  it("keeps only unique product ids, in order", () => {
    expect(parseSavedIds([A, "nope", 5, B, A.toUpperCase(), null])).toEqual([A, B]);
  });

  it("rejects anything that is not a list", () => {
    expect(parseSavedIds("x")).toEqual([]);
    expect(parseSavedIds({ 0: A })).toEqual([]);
    expect(parseSavedIds(undefined)).toEqual([]);
  });

  it("caps the list", () => {
    const many = Array.from({ length: MAX_SAVED + 20 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(parseSavedIds(many)).toHaveLength(MAX_SAVED);
  });
});

describe("toggleSaved", () => {
  it("adds to the front once, and removes", () => {
    expect(toggleSaved([A], B, true)).toEqual([B, A]);
    expect(toggleSaved([B, A], A, true)).toEqual([A, B]);
    expect(toggleSaved([B, A], B, false)).toEqual([A]);
    expect(toggleSaved([], A, false)).toEqual([]);
  });
});
