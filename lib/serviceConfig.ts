import type { ServiceKey } from "@/models/serviceHealth";

/**
 * Whether each service, and the daily cron, has the environment variables its
 * call needs: the same names and the same rule as the code that makes the call.
 * Yes or no only, never a value. For the admin overview alone (#36, spec #12).
 */
export function serviceConfig(): Record<ServiceKey, boolean> {
  const has = (name: string) => Boolean(process.env[name]);
  return {
    slipok: has("SLIPOK_BRANCH_ID") && has("SLIPOK_API_KEY"),
    typhoon: has("OPENTYPHOON_API_KEY") || has("TYPHOON_API_KEY") || has("TYPHOON_OCR_API_KEY"),
    line: has("LINE_CHANNEL_ACCESS_TOKEN"),
    cloudinary: has("CLOUDINARY_CLOUD_NAME") && has("CLOUDINARY_API_KEY") && has("CLOUDINARY_API_SECRET"),
    // Without it the cron route refuses every call.
    "daily-cron": has("CRON_SECRET"),
  };
}
