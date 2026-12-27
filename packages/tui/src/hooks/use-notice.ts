import { useCallback, useState } from "react";
import type { Notice } from "../components";

export function useNotice(warnings: string[]) {
  const [notice, setNotice] = useState<Notice | null>(
    warnings[0] ? { text: warnings[0], tone: "warning" } : null,
  );
  const clearNotice = useCallback(() => setNotice(null), []);
  const setInfo = useCallback((text: string) => setNotice({ text, tone: "info" }), []);
  const setGood = useCallback((text: string) => setNotice({ text, tone: "success" }), []);
  const setWarn = useCallback((text: string) => setNotice({ text, tone: "warning" }), []);
  const setBad = useCallback((text: string) => setNotice({ text, tone: "error" }), []);
  return { notice, setNotice, clearNotice, setInfo, setGood, setWarn, setBad };
}

export type NoticeState = ReturnType<typeof useNotice>;
