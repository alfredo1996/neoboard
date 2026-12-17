"use client";

import { createContext, useContext } from "react";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";
import { paramLabel } from "@/lib/parameter/param-label";

/** The page's selector titles, so a selector can name another by its label (#2682). */
export const ParameterSourceMapContext = createContext<
  ParameterSourceMap | undefined
>(undefined);

/** One parameter's label: its selector's title, else the key as words. */
export function useParamLabelOf(name: string | undefined): string | undefined {
  const sourceMap = useContext(ParameterSourceMapContext);
  return name ? paramLabel(name, sourceMap) : undefined;
}
