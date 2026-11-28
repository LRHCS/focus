import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { DEFAULT_DAY_START_HOUR } from "./aggregate";
import { DEFAULT_SCORE_CONFIG, type ScoreConfig } from "./score";

export const getSetting = <T>(key: string) => invoke<T | null>("get_setting", { key });

/** Score constants + day boundary from Settings (defaults if never changed). */
export function useScoreSettings() {
  const [config, setConfig] = useState<ScoreConfig>(DEFAULT_SCORE_CONFIG);
  const [dayStartHour, setDayStartHour] = useState(DEFAULT_DAY_START_HOUR);
  useEffect(() => {
    getSetting<Partial<ScoreConfig>>("score_config").then((v) => v && setConfig({ ...DEFAULT_SCORE_CONFIG, ...v }));
    getSetting<number>("day_start_hour").then((v) => v !== null && setDayStartHour(v));
  }, []);
  return { config, dayStartHour };
}

/**
 * A setting stored in the app's database. `save` rejects invalid values on the
 * Rust side (see `check_setting` in lib.rs); the message ends up in `error`.
 */
export function useSetting<T>(key: string, fallback: T) {
  const [value, setValue] = useState<T>(fallback);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getSetting<T>(key).then((v) => v !== null && setValue(v));
  }, [key]);

  const save = async (v: T) => {
    try {
      await invoke("set_setting", { key, value: v });
      setValue(v);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };
  return { value, save, error };
}
