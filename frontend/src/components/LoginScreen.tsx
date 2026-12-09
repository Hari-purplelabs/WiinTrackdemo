"use client";

import React, { useEffect, useState } from "react";
import { ArrowRight, CheckCircle2, Lock, ShieldCheck, Smartphone, Sparkles, UserCheck } from "lucide-react";
import type { AuthUser } from "@/lib/types";
import { api, setAuthToken } from "@/lib/api";

interface Props {
  onAuthenticated: (user: AuthUser) => void;
}

export default function LoginScreen({ onAuthenticated }: Props) {
  const [email, setEmail] = useState("owner@wiintrackexports.com");
  const [password, setPassword] = useState("wintrack2026");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [accounts, setAccounts] = useState<
    Array<{ id: number; name: string; email: string; role: "owner" | "manager" | "merchandiser" }>
  >([]);

  useEffect(() => {
    api
      .getAccountsHint()
      .then((res) => setAccounts(res.accounts))
      .catch(() => {});
  }, []);

  const doLogin = async (loginEmail: string, loginPass: string) => {
    setLoading(true);
    setError("");
    try {
      const res = await api.login(loginEmail, loginPass);
      setAuthToken(res.access_token);
      onAuthenticated(res.user);
    } catch (e) {
      setError(String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    doLogin(email, password);
  };

  const quickAccounts = [
    accounts.find((a) => a.role === "owner") || {
      name: "Senthil Kumar",
      email: "owner@wiintrackexports.com",
      role: "owner" as const,
    },
    accounts.find((a) => a.email.startsWith("priya@")) || {
      name: "Priya Dharshini",
      email: "priya@wiintrackexports.com",
      role: "manager" as const,
    },
    accounts.find((a) => a.email.startsWith("ravi@")) || {
      name: "Ravi Shankar",
      email: "ravi@wiintrackexports.com",
      role: "merchandiser" as const,
    },
    accounts.find((a) => a.email.startsWith("prakash@")) || {
      name: "Prakash R",
      email: "prakash@wiintrackexports.com",
      role: "merchandiser" as const,
    },
  ];

  return (
    <div className="min-h-screen bg-[#F6F5F2] p-4 text-[#161514] sm:p-6 lg:p-8">
      <div className="mx-auto grid min-h-[calc(100vh-4rem)] max-w-[1160px] grid-cols-1 overflow-hidden rounded-[28px] border border-[#ECEAE4] bg-white shadow-[0_24px_64px_rgba(20,18,15,0.06)] lg:grid-cols-12">
        {/* Left Atmospheric Editorial Panel (Ref 3 warmth + Ref 1 brand polish) */}
        <div className="wt-dark-glow relative hidden flex-col justify-between p-10 text-white lg:col-span-6 lg:flex">
          <div className="flex items-center gap-3.5">
            <div className="flex items-center justify-center rounded-2xl bg-white/95 px-3 py-1.5 shadow-[0_8px_24px_rgba(0,0,0,0.28)]">
              <img src="/wiintrack-logo.png" alt="Wiintrack Exports" className="h-9 w-auto object-contain" />
            </div>
            <div>
              <div className="text-[15px] font-semibold tracking-tight text-white">Wiintrack Exports</div>
              <div className="text-[11px] text-white/60">Merchandising Operations · Tiruppur</div>
            </div>
          </div>

          <div className="my-auto py-8">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/8 px-3.5 py-1 text-[11px] font-medium text-[#F7B99D] backdrop-blur-md">
              <span className="h-1.5 w-1.5 rounded-full bg-[#F0804B]" />
              Merchandising Pre-Production Control
            </div>
            <h1 className="mt-5 font-serif text-[42px] font-normal leading-[1.12] tracking-[-0.02em] text-white">
              From PO &amp; PDM intake to Test Sample sent — with clarity.
            </h1>
            <p className="mt-4 max-w-md text-sm leading-relaxed text-white/65">
              Track parallel Fit, Strike-Off, Lab Dips, bulk fabric prep, and buyer compliance across KiK, Woolworth, Sinsay, and Golden Touch without spreadsheet blind spots.
            </p>

            {/* Frosted Live Preview Card (Ref 3 glass aesthetic) */}
            <div className="mt-8 rounded-[22px] border border-white/12 bg-white/[0.06] p-5 backdrop-blur-xl">
              <div className="flex items-center justify-between text-xs text-white/70">
                <span className="font-medium text-white">Active Pre-Production Flow</span>
                <span className="rounded-full bg-[#3F6951]/40 px-2.5 py-0.5 text-[10px] font-semibold text-[#B6D7C1]">
                  Live Escalation Engine
                </span>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-3">
                {[
                  { label: "Step 0 Intake", detail: "PO · PDM · Artwork" },
                  { label: "Day-1 Parallel", detail: "Fit · Strike-Off · LD" },
                  { label: "Handoff Gate", detail: "PP → Test Sample" },
                ].map((item) => (
                  <div key={item.label} className="rounded-2xl border border-white/10 bg-black/20 p-3">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#F7B99D]">
                      <CheckCircle2 className="h-3 w-3" />
                      {item.label}
                    </div>
                    <div className="mt-1 text-[11px] text-white/65">{item.detail}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-white/10 pt-5 text-[11px] text-white/50">
            <span>Tiruppur Knitted Garment Export Ops</span>
            <span>App Push · WhatsApp · Email · IVR</span>
          </div>
        </div>

        {/* Right Crisp White Sign-In Column */}
        <div className="flex flex-col justify-center px-6 py-10 sm:px-12 lg:col-span-6 lg:px-14">
          <div className="mx-auto w-full max-w-[400px]">
            <div className="mb-7 flex items-center gap-3 lg:hidden">
              <img src="/wiintrack-logo.png" alt="Wiintrack Exports" className="h-10 w-auto object-contain" />
              <div>
                <div className="text-sm font-semibold text-[#161514]">Wiintrack Exports</div>
                <div className="text-[11px] text-[#8C8880]">Merchandising Ops</div>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">Welcome back</h2>
                <p className="mt-1 text-xs text-[#8C8880]">Sign in to your executive or floor workspace</p>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#FFF3EC] px-2.5 py-1 text-[11px] font-semibold text-[#DC5F30]">
                <Lock className="h-3 w-3" /> RBAC
              </span>
            </div>

            {error && (
              <div className="mt-5 rounded-2xl border border-[#E7C7C4] bg-[#FBF1F0] px-4 py-3 text-xs font-medium text-[#9E4742]">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              <div>
                <label className="text-xs font-medium text-[#5B5852]">Work email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@wiintrackexports.com"
                  className="mt-1.5 w-full rounded-xl border border-[#ECEAE4] bg-[#F9F8F5] px-4 py-3 text-sm text-[#161514] outline-none transition focus:border-[#DC5F30] focus:bg-white focus:ring-4 focus:ring-[#DC5F30]/10"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-[#5B5852]">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="mt-1.5 w-full rounded-xl border border-[#ECEAE4] bg-[#F9F8F5] px-4 py-3 text-sm text-[#161514] outline-none transition focus:border-[#DC5F30] focus:bg-white focus:ring-4 focus:ring-[#DC5F30]/10"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-[#E86D3B] to-[#CE5224] py-3 text-sm font-semibold text-white shadow-[0_4px_14px_rgba(220,95,48,0.28)] transition hover:brightness-105 disabled:opacity-60"
              >
                {loading ? "Signing in..." : "Sign in to Wiintrack"}
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>

            {/* Clean Quick Demo Sign-In */}
            <div className="mt-8 border-t border-[#F2F0EB] pt-6">
              <div className="mb-3 flex items-center justify-between text-[11px] font-medium text-[#8C8880]">
                <span>Quick demo workspaces</span>
                <span className="rounded-md bg-[#F6F5F2] px-2 py-0.5 font-mono text-[10px]">pw: wintrack2026</span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {quickAccounts.map((acc) => (
                  <button
                    key={acc.email}
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      setEmail(acc.email);
                      setPassword("wintrack2026");
                      doLogin(acc.email, "wintrack2026");
                    }}
                    className="group flex items-center gap-2.5 rounded-2xl border border-[#ECEAE4] bg-[#FAF9F6] px-3 py-2.5 text-left text-xs transition hover:border-[#DC5F30]/50 hover:bg-[#FFF8F4]"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white text-[#DC5F30] shadow-xs ring-1 ring-[#ECEAE4] transition group-hover:bg-[#FFF3EC]">
                      {acc.role === "owner" ? (
                        <ShieldCheck className="h-3.5 w-3.5" />
                      ) : acc.role === "manager" ? (
                        <UserCheck className="h-3.5 w-3.5" />
                      ) : (
                        <Smartphone className="h-3.5 w-3.5" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-[#161514]">
                        {acc.name.replace(/\s*\(Owner\)\s*$/i, "")}
                      </div>
                      <div className="text-[10px] capitalize text-[#8C8880]">{acc.role}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
