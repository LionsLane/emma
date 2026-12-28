import type { Metadata } from "next";
import { Talk } from "@/components/Talk";

export const metadata: Metadata = { title: "Talk to EMMA" };

export default function TalkPage() {
  return <Talk />;
}
