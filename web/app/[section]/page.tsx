import { notFound } from "next/navigation";
import { sections, type Section } from "@/lib/office-data";
import { OfficeApp } from "../office/OfficeApp";
export const dynamic = "force-dynamic";
export default async function Page({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  if (!Object.hasOwn(sections, section)) notFound();
  return (
    <OfficeApp
      section={section as Section}
      url={process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""}
      apiKey={process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? ""}
    />
  );
}
