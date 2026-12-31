import { afterEach, describe, expect, it, vi } from "vitest";
import { matchesKnowledge } from "@/lib/ai-faq-match";
import { answerFromModel, isGroundedAnswer, redactContactDetails } from "@/lib/ai-front-desk-fallback";

const brain = {
  business: { name: "Mama Njeri Cakes", location: "Thika", openingHours: "Mon-Sat 8am-6pm" },
  products: [], services: [], faqs: [], knowledge: [], promotions: [],
  delivery: { deliveryEnabled: false, zones: [] }, policies: {}, paymentMethods: { publicInfo: null },
} as any;

const reply = (answer: unknown) =>
  vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] })));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("FAQ matching", () => {
  it("does not match a greeting inside another word", () => {
    expect(matchesKnowledge("hi", "Which days do you deliver?")).toBe(false);
  });
  it("matches a whole question or a specific phrase", () => {
    expect(matchesKnowledge("Do you offer warranty?", "Do you offer warranty")).toBe(true);
    expect(matchesKnowledge("warranty", "Do you offer warranty?")).toBe(true);
  });
});

describe("front desk model fallback", () => {
  it("does nothing without a key", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("GOOGLE_API_KEY", "");
    const fetchMock = reply({ answerable: true, answer: "Yes." });
    vi.stubGlobal("fetch", fetchMock);
    expect(await answerFromModel({ businessId: "a", message: "Is there parking?", brain })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a grounded answer and rejects invented numbers", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key-not-real");
    vi.stubGlobal("fetch", reply({ answerable: true, answer: "We are in Thika." }));
    expect(await answerFromModel({ businessId: "b", message: "Which town?", brain })).toBe("We are in Thika.");
    vi.stubGlobal("fetch", reply({ answerable: true, answer: "It costs KES 500." }));
    expect(await answerFromModel({ businessId: "b", message: "Parking fee?", brain })).toBeNull();
  });

  it("falls back when the model declines or fails", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key-not-real");
    vi.stubGlobal("fetch", reply({ answerable: false, answer: "" }));
    expect(await answerFromModel({ businessId: "c", message: "Is there parking?", brain })).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 429 })));
    expect(await answerFromModel({ businessId: "c", message: "Is there parking?", brain })).toBeNull();
  });

  it("removes contact details and checks numbers", () => {
    expect(redactContactDetails("call 0712 345 678 or a@b.co.ke")).toBe("call [number] or [email]");
    expect(isGroundedAnswer("KES 1,500", "Product: Cake | KES 1500")).toBe(true);
  });
});
