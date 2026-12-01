import { phoneStatus } from "@/lib/phone-status";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return phoneStatus(request, "bootstrap");
}
