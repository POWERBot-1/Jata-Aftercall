/**
 * Website Studio — the four editing capabilities added to reach upstream parity.
 *
 * The components are React, but everything that can be wrong in a way that harms an owner is
 * plain logic: whether a keystroke fires while typing, whether an invalid paste is applied,
 * whether a restore can silently overwrite another window. Those are tested directly here
 * rather than through a DOM, so a regression names the exact rule that broke.
 */
import { describe, expect, it } from "vitest";
import {
  STUDIO_SHORTCUTS,
  isTypingTarget,
  shortcutMatches,
  type ShortcutBinding,
} from "@/components/studio/openpage/StudioShortcuts";
import { STUDIO_VIEWPORTS } from "@/components/studio/openpage/StudioCanvasToolbar";
import {
  STUDIO_EDITING_CAPABILITIES,
  assertRendererParity,
  buildCapabilityInventory,
  summariseCapabilities,
  OPENPAGE_BLOCK_TYPES,
} from "@/lib/studio/capabilityInventory";

function binding(partial: Partial<ShortcutBinding>): ShortcutBinding {
  return { key: "z", label: "x", group: "Editing", description: "x", ...partial };
}

function keyEvent(init: Partial<KeyboardEvent> & { key: string }) {
  return {
    key: init.key,
    metaKey: init.metaKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    shiftKey: init.shiftKey ?? false,
    altKey: init.altKey ?? false,
  };
}

describe("shortcut matching", () => {
  it("treats Ctrl and Cmd as the same modifier", () => {
    expect(shortcutMatches(keyEvent({ key: "z", ctrlKey: true }), binding({ key: "z", meta: true }))).toBe(true);
    expect(shortcutMatches(keyEvent({ key: "z", metaKey: true }), binding({ key: "z", meta: true }))).toBe(true);
  });

  it("distinguishes undo from redo by the shift key", () => {
    const undo = binding({ key: "z", meta: true });
    const redo = binding({ key: "z", meta: true, shift: true });
    expect(shortcutMatches(keyEvent({ key: "z", metaKey: true }), undo)).toBe(true);
    expect(shortcutMatches(keyEvent({ key: "z", metaKey: true }), redo)).toBe(false);
    expect(shortcutMatches(keyEvent({ key: "z", metaKey: true, shiftKey: true }), redo)).toBe(true);
    expect(shortcutMatches(keyEvent({ key: "z", metaKey: true, shiftKey: true }), undo)).toBe(false);
  });

  it("refuses a binding when an unintended modifier is held", () => {
    // Alt+Z must not silently undo.
    expect(shortcutMatches(keyEvent({ key: "z", metaKey: true, altKey: true }), binding({ meta: true }))).toBe(false);
  });

  it("does not fire a bare key when a modifier is held", () => {
    // Ctrl+S must not trigger a plain "s" binding, and a plain "s" must not fire on Ctrl+S.
    expect(shortcutMatches(keyEvent({ key: "s", ctrlKey: true }), binding({ key: "s" }))).toBe(false);
    expect(shortcutMatches(keyEvent({ key: "s" }), binding({ key: "s", meta: true }))).toBe(false);
  });

  it("matches the escape cheat-sheet and viewport keys as documented", () => {
    const escape = STUDIO_SHORTCUTS.find((entry) => entry.key === "escape");
    expect(escape).toBeTruthy();
    expect(shortcutMatches(keyEvent({ key: "Escape" }), escape!)).toBe(true);

    const desktop = STUDIO_SHORTCUTS.find((entry) => entry.label === "Alt 1");
    expect(desktop?.key).toBe("1");
    expect(shortcutMatches(keyEvent({ key: "1", altKey: true }), desktop!)).toBe(true);
  });
});

describe("typing guard", () => {
  it("stands down inside every kind of text field", () => {
    for (const tag of ["input", "textarea", "select"]) {
      const element = { tagName: tag.toUpperCase() } as unknown as EventTarget;
      expect(isTypingTarget(element), tag).toBe(true);
    }
  });

  it("stands down inside contenteditable regions", () => {
    const element = { tagName: "DIV", isContentEditable: true } as unknown as EventTarget;
    expect(isTypingTarget(element)).toBe(true);
  });

  it("does not stand down on ordinary elements", () => {
    expect(isTypingTarget({ tagName: "DIV" } as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("shortcut table integrity", () => {
  it("documents every binding the hook can fire", () => {
    // Both the hook and the cheat-sheet read this table; if a binding is added without a label
    // the modal would render a blank row rather than fail, so assert it explicitly.
    for (const entry of STUDIO_SHORTCUTS) {
      expect(entry.label.length, `label for ${entry.key}`).toBeGreaterThan(0);
      expect(entry.description.length, `description for ${entry.key}`).toBeGreaterThan(0);
    }
  });

  it("has no duplicate modifiers+key pair, which would make one binding unreachable", () => {
    const seen = new Set<string>();
    for (const entry of STUDIO_SHORTCUTS) {
      const signature = `${entry.key}|${Boolean(entry.meta)}|${Boolean(entry.shift)}|${Boolean(entry.alt)}`;
      expect(seen.has(signature), `duplicate binding ${signature}`).toBe(false);
      seen.add(signature);
    }
  });
});

describe("viewport model", () => {
  it("covers the three viewports upstream offers, in ascending width", () => {
    expect(STUDIO_VIEWPORTS.map((entry) => entry.key)).toEqual(["desktop", "tablet", "mobile"]);
    const widths = STUDIO_VIEWPORTS.map((entry) => entry.width);
    expect(widths).toEqual([...widths].sort((a, b) => b - a));
  });

  it("keeps the mobile width a real phone width, not a narrow desktop", () => {
    const mobile = STUDIO_VIEWPORTS.find((entry) => entry.key === "mobile");
    expect(mobile!.width).toBeLessThanOrEqual(430);
  });
});

describe("capability inventory", () => {
  it("claims exactly the 19 block types upstream registers", () => {
    expect(OPENPAGE_BLOCK_TYPES).toHaveLength(19);
    expect(new Set(OPENPAGE_BLOCK_TYPES).size).toBe(19);
  });

  it("detects renderer drift in both directions", () => {
    const complete = assertRendererParity([...OPENPAGE_BLOCK_TYPES]);
    expect(complete.ok).toBe(true);

    const missing = assertRendererParity(OPENPAGE_BLOCK_TYPES.filter((type) => type !== "video") as string[]);
    expect(missing.ok).toBe(false);
    expect(missing.missing).toEqual(["video"]);

    const extra = assertRendererParity([...OPENPAGE_BLOCK_TYPES, "carousel"] as string[]);
    expect(extra.ok).toBe(false);
    expect(extra.extra).toEqual(["carousel"]);
  });

  it("marks every editing capability with a real status and a gap when not implemented", () => {
    for (const capability of STUDIO_EDITING_CAPABILITIES) {
      expect(["implemented", "partial", "not_implemented"]).toContain(capability.status);
      if (capability.status !== "implemented") {
        expect(capability.gap.length, `${capability.key} needs a stated gap`).toBeGreaterThan(20);
      } else {
        expect(capability.gap).toBe("");
      }
      expect(capability.upstreamSource.length).toBeGreaterThan(0);
    }
  });

  it("summarises truthfully rather than reporting everything as implemented", () => {
    const summary = summariseCapabilities();
    expect(summary.total).toBeGreaterThan(19 + 41);
    expect(summary.implemented).toBeGreaterThan(60);
    // The inventory must be able to say "no" — an all-green summary is a smell.
    expect(summary.notImplemented).toBeGreaterThan(0);
    expect(summary.implemented + summary.partial + summary.notImplemented).toBe(summary.total);
  });

  it("counts 42 variants, matching upstream 9818eb4", () => {
    const inventory = buildCapabilityInventory();
    const variants = inventory.filter((entry) => entry.group === "variants");
    expect(variants).toHaveLength(42);
  });
});
