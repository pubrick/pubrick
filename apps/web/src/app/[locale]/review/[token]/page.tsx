import type { Metadata } from "next";
import ClientReviewPage from "./review-client";

export const metadata: Metadata = {
  title: "Review draft · Pubrick",
  robots: { index: false, follow: false, noarchive: true },
};

export default async function ReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ week?: string }>;
}) {
  const { token } = await params;
  const week = (await searchParams).week === "1";
  return <ClientReviewPage key={token} token={token} week={week} />;
}
