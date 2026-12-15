import type { Metadata } from "next";
import { LegalPage, type LegalSection } from "../_components/legal-page";

// The public "how do I delete my account" page. Google Play asks every app that
// lets people create an account for a web address where they can find out how
// to delete it without reinstalling the app (Data safety → Delete account URL);
// both apps point there. What it says must match what deletion actually does:
// lib/account/delete-account.ts (customers) and the mechanic route
// app/api/mobile/v1/mechanic/account/delete. Change one, change the other.

export const metadata: Metadata = {
  title: "Delete your account | Book My Tech",
  description:
    "How to delete your Book My Tech account from the app, the website or by email, and what happens to your information when you do.",
};

const sections: LegalSection[] = [
  {
    heading: "Customers",
    body: [
      "In the Book My Tech app: open Settings, tap Delete account, confirm with your password, then confirm again.",
      "On the website: sign in, go to Settings in your dashboard, and choose Delete account.",
    ],
  },
  {
    heading: "Mechanics",
    body: [
      "In the Book My Tech Mechanic app: open Account, tap Delete account, confirm with your password, then confirm again.",
    ],
  },
  {
    heading: "By email",
    body: [
      "If you can't sign in, email support@bookmytech.co.uk from the address on your account and ask us to delete it. We'll confirm it's you, then delete it and reply to let you know.",
    ],
  },
  {
    heading: "What's deleted",
    bullets: [
      "Your sign-in, straight away, on every device.",
      "Your name, phone number, saved addresses, vehicles and saved cards.",
      "For mechanics: your profile photo and the documents you uploaded.",
      "Reminders that haven't been sent yet, and any unused account credit.",
    ],
  },
  {
    heading: "What we keep, and why",
    body: [
      "Records of completed bookings and payments are kept with your contact details removed. The law requires us to keep financial records for six years, and the other person on the job still needs their own record of it. Reviews stay, no longer linked to you.",
    ],
  },
  {
    heading: "When you can't delete yet",
    body: [
      "You can't delete your account while a booking is still in progress, while a dispute or case is open, or while a quote is waiting for your answer. Mechanics also can't while money is still owed either way. The app will tell you which, and you can delete it once that's settled. If you're stuck, email us.",
    ],
  },
];

export default function DeleteAccountPage() {
  return (
    <LegalPage
      eyebrow="Your account"
      title="Delete your account"
      intro="You can delete your Book My Tech account at any time from the app or the website, or by emailing us."
      lastUpdated="15 December 2026"
      sections={sections}
    />
  );
}
