import { en, type Messages } from "./en";
import { ja } from "./ja";
import { ko } from "./ko";
import type { Locale } from "./locales";
import { zh } from "./zh";

const MESSAGES: Record<Locale, Messages> = {
  en,
  ko,
  ja,
  zh,
};

export const messagesFor = (locale: Locale): Messages => MESSAGES[locale];
