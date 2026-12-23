// The sign-in code step (D-063, SECURITY.md §1): a wrong code stays on the step; a sign-in that
// is over (timed out, too many wrong codes, no more resends) goes back to the password form;
// a 429 shows the API's sentence. The API answers 401 for both a wrong code and a sign-in that
// is over; only the sentence tells them apart. A 401 with the "signed in elsewhere" type is
// recognised so the sign-in page can say why.
import { describe, expect, it } from "vitest";
import { ProblemError } from "@empire/api-client";
import { codeOutcome, signedInElsewhere, SIGNED_IN_ELSEWHERE } from "@/lib/auth/signInCode";

const problem = (status: number, detail: string) =>
  new ProblemError({ type: "about:blank", title: "Error", status, detail });

describe("sign-in code answers", () => {
  it("tells a wrong code from a sign-in that is over", () => {
    expect(
      codeOutcome(problem(401, "That code isn't right. Check the latest email and try again.")),
    ).toEqual({
      result: "wrong",
      message: "That code isn't right. Check the latest email and try again.",
    });
    for (const over of [
      "Your sign-in timed out. Enter your email and password again.",
      "Too many wrong codes. Enter your email and password again for a new code.",
      "No more codes for this sign-in. Enter your email and password again.",
    ]) {
      expect(codeOutcome(problem(over.startsWith("No more") ? 429 : 401, over))).toEqual({
        result: "expired",
        message: over,
      });
    }
  });

  it("shows waits and treats anything else as no answer", () => {
    expect(codeOutcome(problem(429, "Too many attempts. Try again in 15 minutes."))).toEqual({
      result: "wait",
      message: "Too many attempts. Try again in 15 minutes.",
    });
    expect(
      codeOutcome(problem(429, "A new code can be sent a minute after the last one.")).result,
    ).toBe("wait");
    expect(codeOutcome(new Error("network")).result).toBe("offline");
    expect(codeOutcome(problem(500, "Boom")).result).toBe("offline");
  });
});

describe("signed in on another device", () => {
  it("is recognised only by its problem type", () => {
    expect(signedInElsewhere({ type: SIGNED_IN_ELSEWHERE, status: 401 })).toBe(true);
    expect(signedInElsewhere({ type: "about:blank", status: 401 })).toBe(false);
    expect(signedInElsewhere(null)).toBe(false);
    expect(signedInElsewhere("x")).toBe(false);
  });
});
