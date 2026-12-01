import { OfficeApp } from "./office/OfficeApp";
export const dynamic = "force-dynamic";
export default function Page() {
  return (
    <OfficeApp
      section="today"
      url={process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""}
      apiKey={process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? ""}
    />
  );
}
