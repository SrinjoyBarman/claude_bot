import { describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ screen: {} }));
const { pickDisplay } = await import("../src/main/connectors/computerUse");

const mac = { id: 1, internal: true } as Electron.Display;
const benq = { id: 2, internal: false } as Electron.Display;

describe("which screen screen-control uses", () => {
  it("auto prefers the external monitor over the laptop screen", () => {
    expect(pickDisplay("auto", [mac, benq], mac)).toBe(benq);
  });
  it("auto falls back to the main display with no monitor", () => {
    expect(pickDisplay("auto", [mac], mac)).toBe(mac);
  });
  it("main and index pick exactly", () => {
    expect(pickDisplay("main", [mac, benq], mac)).toBe(mac);
    expect(pickDisplay(1, [mac, benq], mac)).toBe(benq);
    expect(pickDisplay(5, [mac, benq], mac)).toBe(mac);
  });
});
