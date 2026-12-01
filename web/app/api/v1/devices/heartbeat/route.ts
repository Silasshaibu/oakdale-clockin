import { phoneStatus } from "@/lib/phone-status";

export function POST(request: Request) {
  return phoneStatus(request, "heartbeat");
}
