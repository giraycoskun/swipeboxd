import { useState } from "react";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Button } from "@/components/ui/button";

import { CardDescription } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Warning,
} from "@phosphor-icons/react/dist/ssr";
import { ProviderType } from "@/lib/providers/types";
import {
  ArrowSquareOut,
  Copy,
  Check,
} from "@phosphor-icons/react/dist/ssr";
import { cn } from "@/lib/utils";

interface AuthCodeViewProps {
  code: string;
  copied: boolean;
  onCopy: () => void;
  onCancel: () => void;
  variant: "quick-connect" | "plex-pin";
  authUrl?: string;
}

const truncatePlexPin = (pin: string): string => {
  if (pin.length <= 4) {
    return pin;
  }

  return `${pin.slice(0, 5)}...${pin.slice(-5)}`;
};

function AuthCodeView({ code, copied, onCopy, onCancel, variant, authUrl }: AuthCodeViewProps) {
  const isPlex = variant === "plex-pin";
  const displayCode = isPlex ? truncatePlexPin(code) : code;

  return (
    <div className="flex flex-col items-center space-y-6 py-4">
      <div className="relative group">
        <div className={cn("flex flex-row items-center text-primary font-mono bg-muted p-4 rounded-lg border border-primary/20", isPlex ? 'text-xl tracking-[0.15em] font-bold' : 'text-3xl tracking-[0.5em] font-black')}>
          {displayCode}
          <Button
            variant="outline"
            size="icon"
            className="ml-2"
            onClick={onCopy}
            title="Copy to clipboard"
          >
            {copied ? (
              <Check className="h-4 w-4 " />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </Button>
        </div>
      </div>
      {isPlex && authUrl && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => window.open(authUrl, "_blank")}
          className="gap-2"
        >
          <ArrowSquareOut className="h-4 w-4" />
          Open Plex
        </Button>
      )}
      <p className="text-xs text-center text-muted-foreground max-w-[280px]">
        {isPlex ? (
          <>
            Enter this code in the{" "}
            <a
              href={authUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground font-semibold hover:underline"
            >
              Plex app
            </a>
            {" "}or click the button to open Plex directly.
          </>
        ) : (
          <>
            Go to <span className="text-foreground font-semibold">Settings → Quick Connect</span> on your logged-in device to authorize.
          </>
        )}
      </p>
      <Button
        variant="ghost"
        size="sm"
        onClick={onCancel}
        className="text-muted-foreground hover:text-foreground"
      >
        Cancel
      </Button>
    </div>
  );
}

interface AuthViewProps {
  provider: string;
  providerLock: boolean;
  serverUrl: string;
  setServerUrl: (val: string) => void;
  serverUrlPlaceholder?: string;
  username: string;
  setUsername: (val: string) => void;
  password: string;
  setPassword: (val: string) => void;
  loading: boolean;
  handleLogin: (e: React.FormEvent) => void;
  startQuickConnect: () => void;
  qcCode: string | null;
  copied: boolean;
  copyToClipboard: () => void;
  setQcCode: (val: string | null) => void;
  hasQuickConnect: boolean;
  /** Only true when Quick Connect is the alternative door — see `passwordFormHidden()`. */
  hidePasswordForm: boolean;
  isExperimental: boolean;
  startPlexPinAuth?: () => void;
  plexPinCode?: string | null;
  setPlexPinCode?: (val: string | null) => void;
  plexAuthUrl?: string | null;
  /** Submit label tailored to the entry intent (create vs join). */
  submitLabel?: string;
  /** Disable submission while a required field (e.g. session code) is missing. */
  submitDisabled?: boolean;
}

export function AuthView({
  provider,
  providerLock,
  serverUrl,
  setServerUrl,
  serverUrlPlaceholder,
  username,
  setUsername,
  password,
  setPassword,
  loading,
  handleLogin,
  startQuickConnect,
  qcCode,
  copied,
  copyToClipboard,
  setQcCode,
  hasQuickConnect,
  hidePasswordForm,
  isExperimental,
  startPlexPinAuth,
  plexPinCode,
  setPlexPinCode,
  plexAuthUrl,
  submitLabel,
  submitDisabled,
}: AuthViewProps) {
  const providerName = provider[0].toUpperCase() + provider.substring(1);
  const isPlex = provider === ProviderType.PLEX;
  const [pinCopied, setPinCopied] = useState(false);
  const disabled = loading || !!submitDisabled;

  const handlePinCopy = () => {
    if (plexPinCode) {
      navigator.clipboard.writeText(plexPinCode);
      setPinCopied(true);
      setTimeout(() => setPinCopied(false), 2000);
    }
  };

  return (
    <>
      {qcCode ? (
        <AuthCodeView
          code={qcCode}
          copied={copied}
          onCopy={copyToClipboard}
          onCancel={() => setQcCode(null)}
          variant="quick-connect"
        />
      ) : plexPinCode && plexAuthUrl && isPlex ? (
        <AuthCodeView
          code={plexPinCode}
          authUrl={plexAuthUrl}
          copied={pinCopied}
          onCopy={handlePinCopy}
          onCancel={() => setPlexPinCode?.(null)}
          variant="plex-pin"
        />
      ) : (
        <form onSubmit={handleLogin} className="space-y-3">
          <CardDescription>
            {isPlex
              ? 'Sign in to link with your Plex account'
              : hidePasswordForm
              ? `Sign in with ${providerName} Quick Connect`
              : `Enter your ${providerName} credentials`
            }
          </CardDescription>

          {!providerLock && (
            <Input
              placeholder={
                serverUrlPlaceholder || (
                  provider === ProviderType.JELLYFIN
                    ? "Jellyfin Server URL"
                    : provider === ProviderType.EMBY
                    ? "Emby Server URL"
                    : "Plex Server URL (optional)"
                )
              }
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              className="bg-muted border-input text-xs h-8"
            />
          )}

          {isPlex ? (
            <>
              <Button
                type="button"
                className="w-full mt-2 font-semibold"
                onClick={startPlexPinAuth}
                disabled={disabled}
              >
                {loading ? "Creating PIN..." : submitLabel || "Sign in with PIN"}
              </Button>
            </>
          ) : hidePasswordForm ? (
            // Password sign-in is switched off on this install (HIDE_PASSWORD_LOGIN) and Quick
            // Connect is the door below. Say so instead of leaving a form with no explanation.
            <p className="text-xs text-muted-foreground">
              Password sign-in is turned off on this server. Start Quick Connect here and approve
              the code in {providerName} to continue.
            </p>
          ) : (
            <>
              <Input
                placeholder="Username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="bg-muted border-input"
              />
              <PasswordInput
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />

              <Button type="submit" className="w-full mt-2 font-semibold" disabled={disabled}>
                {loading ? "Connecting..." : submitLabel || "Log in"}
              </Button>
            </>
          )}

          {hasQuickConnect && !isPlex && (
            <>
              {!hidePasswordForm && (
                <div className="relative py-1">
                  <div className="absolute inset-0 flex items-center">
                    <span className="w-full border-t border-border" />
                  </div>
                  <div className="relative flex justify-center text-[10px] uppercase">
                    <span className="bg-card px-2 text-muted-foreground">Or</span>
                  </div>
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                className="w-full hover:bg-accent h-9 font-semibold"
                onClick={startQuickConnect}
                disabled={disabled}
              >
                Quick Connect
              </Button>
            </>
          )}
          {isExperimental && (
            <Alert className="max-w-full mt-2 ">
              <Warning className="text-amber-600!"/>
              <AlertTitle className="whitespace-nowrap">Experimental provider integration</AlertTitle>
              <AlertDescription className="text-xs">
                Certain features may not work as expected.
              </AlertDescription>
            </Alert>
          )}
        </form>
      )}
    </>
  );
}
