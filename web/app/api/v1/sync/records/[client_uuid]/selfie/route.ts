import { uploadSelfie } from "@/lib/phone-uploads";

export async function POST(request: Request, context: { params: Promise<{client_uuid: string}> }) {
  const {client_uuid} = await context.params;
  return uploadSelfie(request,client_uuid);
}
