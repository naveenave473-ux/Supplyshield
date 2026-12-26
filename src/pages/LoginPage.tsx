import React, { useState } from 'react';
import { ShieldCheck, Lock, Mail, ArrowRight, AlertCircle } from 'lucide-react';
import { Background3DScene } from '../components/3d/Background3DScene';
import { SupplyShieldLogo } from '../components/common/SupplyShieldLogo';
import { NeumorphicButton } from '../components/common/NeumorphicButton';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';

const DEMO_ACCOUNTS = [
  { label: 'Admin (VP)', email: 'elena.rostova@supplyshield.io', role: 'Full Access' },
  { label: 'Buyer', email: 'buyer@supplyshield.io', role: 'POs & Imports' },
  { label: 'Analyst', email: 'analyst@supplyshield.io', role: 'Read + Scans' },
];

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const [email, setEmail] = useState('elena.rostova@supplyshield.io');
  const [password, setPassword] = useState('SupplyShield!2026');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      await login(email.trim(), password);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to reach SupplyShield API server. Make sure the backend is running on port 4000.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen relative flex items-center justify-center p-4 overflow-hidden text-white">
      <Background3DScene />

      <div className="relative z-10 w-full max-w-md liquid-glass-strong rounded-3xl border border-white/20 p-8 shadow-[0_30px_80px_rgba(0,0,0,0.9)] space-y-6">
        <div className="flex flex-col items-center text-center space-y-3">
          <SupplyShieldLogo size="lg" />
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#0FD3F2]/10 border border-[#0FD3F2]/30 text-[#0FD3F2] text-[10px] font-mono uppercase tracking-widest">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Live Command Center Auth</span>
          </div>
          <p className="text-xs text-white/60 leading-relaxed max-w-xs">
            Sign in to connect to the live SupplyShield API, real-time telemetry stream, and risk engine.
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-[#921CC0]/15 border border-[#921CC0]/40 text-xs text-white flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-[#921CC0] flex-shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-[11px] font-mono uppercase tracking-wider text-white/60 block">
              Work Email
            </label>
            <div className="relative flex items-center">
              <Mail className="w-4 h-4 text-[#0FD3F2] absolute left-3.5 pointer-events-none" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@supplyshield.io"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-black/50 border border-white/15 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[#0FD3F2]/60"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] font-mono uppercase tracking-wider text-white/60 block">
              Password
            </label>
            <div className="relative flex items-center">
              <Lock className="w-4 h-4 text-[#0FD3F2] absolute left-3.5 pointer-events-none" />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-black/50 border border-white/15 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[#0FD3F2]/60"
              />
            </div>
          </div>

          <NeumorphicButton
            type="submit"
            variant="primary"
            size="lg"
            isLoading={isSubmitting}
            rightIcon={<ArrowRight className="w-4 h-4" />}
            className="w-full font-semibold"
          >
            Enter Command Center
          </NeumorphicButton>
        </form>

        <div className="pt-4 border-t border-white/[0.08] space-y-2.5">
          <div className="flex items-center justify-between text-[10px] font-mono text-white/50 uppercase tracking-wider">
            <span>Demo Seed Accounts</span>
            <span>Password prefilled</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {DEMO_ACCOUNTS.map((acct) => (
              <button
                key={acct.email}
                type="button"
                onClick={() => {
                  setEmail(acct.email);
                  setPassword('SupplyShield!2026');
                  setError(null);
                }}
                className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${
                  email === acct.email
                    ? 'bg-[#0FD3F2]/15 border-[#0FD3F2]/50 text-white'
                    : 'bg-white/[0.03] border-white/10 text-white/70 hover:text-white hover:border-white/25'
                }`}
              >
                <span className="block text-[11px] font-semibold">{acct.label}</span>
                <span className="block text-[9px] font-mono text-white/50">{acct.role}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
