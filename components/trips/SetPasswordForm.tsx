"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * Optional "save your login" form shown on the booked confirmation screen.
 * Lets a guest-created account (email or anonymous) set a password so they
 * can sign back in without needing a magic link next time.
 */
export function SetPasswordForm({ tripId, accessToken }: { tripId: string; accessToken: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (done) {
    return <p className="text-[15px] text-slate">Password saved — you can now sign in with your email and password.</p>;
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setBusy(true);
    setError(null);
    const res = await fetch("/api/auth/set-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tripId, accessToken, email: email.trim(), password }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Couldn't save. Try again.");
      return;
    }
    setDone(true);
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1">
        <span className="text-[13px] font-semibold text-slate">Email</span>
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          required
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-[13px] font-semibold text-slate">Password</span>
        <Input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="8+ characters"
          autoComplete="new-password"
          minLength={8}
          required
        />
      </label>
      {error && <p className="text-sm text-error">{error}</p>}
      <Button type="submit" size="sm" disabled={busy || !email.trim() || password.length < 8}>
        {busy ? "Saving…" : "Save password"}
      </Button>
    </form>
  );
}
