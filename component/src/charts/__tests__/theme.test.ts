import { describe, it, expect, vi } from "vitest";
import {
  CITRINE_LIGHT,
  CITRINE_DARK,
  HASTINGS_LIGHT,
  HASTINGS_DARK,
  THEME_LIGHT,
  THEME_DARK,
  registerNeoboardThemes,
} from "../theme";

describe("chart theme", () => {
  describe("palette constants", () => {
    it("CITRINE_LIGHT has 10 colors", () => {
      expect(CITRINE_LIGHT).toHaveLength(10);
    });

    it("CITRINE_DARK has 10 colors", () => {
      expect(CITRINE_DARK).toHaveLength(10);
    });

    it("all light colors are valid hsl() strings", () => {
      for (const c of CITRINE_LIGHT) {
        expect(c).toMatch(/^hsl\(\d+,\s*\d+%,\s*\d+%\)$/);
      }
    });

    it("all dark colors are valid hsl() strings", () => {
      for (const c of CITRINE_DARK) {
        expect(c).toMatch(/^hsl\(\d+,\s*\d+%,\s*\d+%\)$/);
      }
    });

    it("light and dark palettes have no duplicate colors", () => {
      expect(new Set(CITRINE_LIGHT).size).toBe(10);
      expect(new Set(CITRINE_DARK).size).toBe(10);
    });
  });

  describe("theme names", () => {
    it("THEME_LIGHT is 'neoboard-light'", () => {
      expect(THEME_LIGHT).toBe("neoboard-light");
    });

    it("THEME_DARK is 'neoboard-dark'", () => {
      expect(THEME_DARK).toBe("neoboard-dark");
    });
  });

  describe("registerNeoboardThemes", () => {
    it("registers both light and dark themes", () => {
      const mockRegister = vi.fn();
      registerNeoboardThemes(mockRegister);
      expect(mockRegister).toHaveBeenCalledTimes(2);
      expect(mockRegister).toHaveBeenCalledWith(
        THEME_LIGHT,
        expect.objectContaining({ color: HASTINGS_LIGHT }),
      );
      expect(mockRegister).toHaveBeenCalledWith(
        THEME_DARK,
        expect.objectContaining({ color: HASTINGS_DARK }),
      );
    });

    it("sets transparent background on both themes", () => {
      const mockRegister = vi.fn();
      registerNeoboardThemes(mockRegister);
      for (const call of mockRegister.mock.calls) {
        expect(call[1].backgroundColor).toBe("transparent");
      }
    });

    it("includes axis styling in light theme", () => {
      const mockRegister = vi.fn();
      registerNeoboardThemes(mockRegister);
      const lightTheme = mockRegister.mock.calls.find(
        (c: unknown[]) => c[0] === THEME_LIGHT,
      )![1];
      expect(lightTheme.categoryAxis).toBeDefined();
      expect(lightTheme.valueAxis).toBeDefined();
    });

    it("includes axis styling in dark theme", () => {
      const mockRegister = vi.fn();
      registerNeoboardThemes(mockRegister);
      const darkTheme = mockRegister.mock.calls.find(
        (c: unknown[]) => c[0] === THEME_DARK,
      )![1];
      expect(darkTheme.categoryAxis).toBeDefined();
      expect(darkTheme.valueAxis).toBeDefined();
    });

    it.each([THEME_LIGHT, THEME_DARK])(
      "%s axis titles match the tick label ink, 12px regular (#2706)",
      (name) => {
        const mockRegister = vi.fn();
        registerNeoboardThemes(mockRegister);
        const theme = mockRegister.mock.calls.find(
          (c: unknown[]) => c[0] === name,
        )![1];
        for (const axis of ["categoryAxis", "timeAxis", "valueAxis"]) {
          expect(theme[axis].nameTextStyle).toEqual(
            expect.objectContaining({
              color: theme[axis].axisLabel.color,
              fontSize: 12,
              fontWeight: "normal",
            }),
          );
        }
      },
    );
  });
});
