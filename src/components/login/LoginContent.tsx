"use client";
import { useEffect, useState, useCallback, useMemo } from "react";
import { Card, CardContent, CardDescription } from "@/components/ui/card";
import { toast } from "sonner";
import { useQuickConnectUpdates } from "@/lib/use-updates";
import { usePlexPinAuth } from "@/hooks/usePlexPinAuth";
import Image from "next/image";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import logoLight from "../../../public/favicon.svg"
import logoDark from "../../../public/favicon-dark.svg"
import { apiClient } from "@/lib/api-client";
import { cn, getErrorMessage } from "@/lib/utils";
import { useRuntimeConfig } from "@/lib/runtime-config";
import { passwordFormHidden } from "@/lib/login-mode";
import type { MovieAvatarId } from "@/lib/movie-avatars";
import { PROVIDER_CAPABILITIES, ProviderType } from "@/lib/providers/types";
import { createPlexPinClient, buildPlexAuthUrl } from "@/lib/plex/client-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ArrowLeft, Plus, UserPlus } from "@phosphor-icons/react/dist/ssr";

import { AdminInitializedView } from "./AdminInitializedView";
import { AuthView } from "./AuthView";
import { UniversalView } from "./UniversalView";
import { ProfileAvatarPicker } from "../profile/ProfileAvatarPicker";
import { SecureContextCopyFallback } from "../SecureContextCopyFallback";

/** Server-resolved query string. The login page hands these down as plain values. */
type SearchParamsRecord = Record<string, string | string[] | undefined>;

interface LoginContentProps {
  searchParams?: SearchParamsRecord;
}

const NO_SEARCH_PARAMS: SearchParamsRecord = {};

type EntryMode = "choose" | "create" | "join";

export default function LoginContent({ searchParams: initialSearchParams = NO_SEARCH_PARAMS }: LoginContentProps) {
  const { capabilities: initialCapabilities, basePath, provider, providerLock, providerUrls, hidePasswordLogin } = useRuntimeConfig();

  const [entryMode, setEntryMode] = useState<EntryMode>("choose");
  const [bringData, setBringData] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState<string>(providerLock ? provider : "");

  const capabilities = useMemo(() => {
    if (providerLock) return initialCapabilities;
    return PROVIDER_CAPABILITIES[selectedProvider as ProviderType] || initialCapabilities;
  }, [selectedProvider, providerLock, initialCapabilities]);
  const isLetterboxd = selectedProvider === ProviderType.LETTERBOXD;
  const isDisplayNameLogin = selectedProvider === ProviderType.TMDB || isLetterboxd;

  // Pre-fill the server URL placeholder with the admin-configured env var for the selected provider
  const serverUrlPlaceholder = useMemo(() => {
    if (providerLock) return '';
    const urls = providerUrls;
    if (!urls) return '';
    switch (selectedProvider) {
      case ProviderType.JELLYFIN: return urls.jellyfin;
      case ProviderType.EMBY:     return urls.emby;
      case ProviderType.PLEX:     return urls.plex;
      default:                    return '';
    }
  }, [selectedProvider, providerLock, providerUrls]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [serverUrl, setServerUrl] = useState("");
  const [tmdbToken, setTmdbToken] = useState("");
  const [watchlistUsername, setWatchlistUsername] = useState("");
  const [guestName, setGuestName] = useState("");
  const [guestSessionCode, setGuestSessionCode] = useState("");
  const [avatarId, setAvatarId] = useState<MovieAvatarId | null>(null);
  const [loading, setLoading] = useState(false);

  const [wasMadeAdmin, setWasMadeAdmin] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isFallbackOpen, setIsFallbackOpen] = useState(false);
  const [qcCode, setQcCode] = useState<string | null>(null);
  const [qcSecret, setQcSecret] = useState<string | null>(null);
  const [plexPinId, setPlexPinId] = useState<number | null>(null);
  const [plexPinCode, setPlexPinCode] = useState<string | null>(null);
  const [plexAuthUrl, setPlexAuthUrl] = useState<string | null>(null);

  // `useSearchParams()` would defer this whole screen behind a Suspense boundary, so the form only
  // appeared after hydration and every Radix id inside it was generated twice. The page reads the
  // query on the server and passes it down; the same `get` shape keeps the call sites unchanged.
  const searchParams = useMemo(() => ({
    get: (key: string) => {
      const value = initialSearchParams[key];
      return Array.isArray(value) ? value[0] ?? null : value ?? null;
    },
  }), [initialSearchParams]);

  const sessionCodeParam = useMemo(() => {
    const directJoin = searchParams.get("join");
    if (directJoin) return directJoin.trim().toUpperCase();
    const callbackUrl = searchParams.get("callbackUrl");
    if (callbackUrl) {
      try {
        const url = new URL(callbackUrl, "http://n");
        const code = url.searchParams.get("join");
        return code ? code.trim().toUpperCase() : null;
      } catch {
        return null;
      }
    }
    return null;
  }, [searchParams]);

  const effectiveJoinCode = (sessionCodeParam || guestSessionCode).trim().toUpperCase();

  useEffect(() => {
    if (!sessionCodeParam) return;
    setGuestSessionCode(sessionCodeParam);
    setEntryMode("join");
  }, [sessionCodeParam]);

  const callbackDestination = useCallback(() => {
    return searchParams.get("callbackUrl") || `${basePath}/`;
  }, [searchParams, basePath]);

  const completeEntry = useCallback(async () => {
    if (entryMode === "create") {
      await apiClient.post("/api/session", { action: "create", allowGuestLending: true });
    } else if (entryMode === "join") {
      await apiClient.post("/api/session", { action: "join", code: effectiveJoinCode });
    }
  }, [entryMode, effectiveJoinCode]);

  const copyToClipboard = async () => {
    if (qcCode) {
      if (!window.isSecureContext || !navigator.clipboard) {
        setIsFallbackOpen(true);
        return;
      }
      await navigator.clipboard.writeText(qcCode);
      setCopied(true);
      toast.success("Code copied to clipboard", { position: 'top-right' });
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const onAuthorized = useCallback((data?: any) => {
    // Quick Connect / Plex PIN authenticated the cookie; now open the session
    // the entry flow asked for (create, or join with the member's own source).
    completeEntry()
      .then(() => {
        if (data?.wasMadeAdmin) {
          setWasMadeAdmin(true);
          setLoading(false);
        } else {
          window.location.href = callbackDestination();
        }
      })
      .catch((err) => {
        setLoading(false);
        toast.error("Authenticated, but the session could not be opened", {
          description: getErrorMessage(err),
          position: 'top-right',
        });
      });
  }, [completeEntry, callbackDestination]);

  useQuickConnectUpdates(qcSecret, onAuthorized);

  // Custom wrapper for usePlexPinAuth to handle 400 errors
  usePlexPinAuth(plexPinId, (data) => {
    // Stop polling if we got a successful auth
    setPlexPinId(null);
    onAuthorized(data);
  });

  const resetTransientAuth = () => {
    setLoading(false);
    setQcCode(null);
    setQcSecret(null);
    setPlexPinId(null);
    setPlexPinCode(null);
    setPlexAuthUrl(null);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();

    if (entryMode === "create" && !providerLock && !selectedProvider) {
      toast.error("Choose a data source to create your session");
      return;
    }
    if (entryMode === "join" && effectiveJoinCode.length !== 4) {
      toast.error("Enter a 4-character session code");
      return;
    }

    setLoading(true);

    const config: any = {};
    if (selectedProvider === ProviderType.JELLYFIN || selectedProvider === ProviderType.PLEX || selectedProvider === ProviderType.EMBY) {
      if (serverUrl) config.serverUrl = serverUrl;
    } else if (selectedProvider === ProviderType.TMDB) {
      if (tmdbToken) config.tmdbToken = tmdbToken;
    } else if (isLetterboxd) {
      config.watchlistUsername = watchlistUsername.trim();
    }

    const promise = async () => {
      const res = await apiClient.post("/api/auth/login", {
        username,
        password: password || undefined,
        provider: providerLock ? undefined : selectedProvider,
        config: providerLock ? undefined : config,
        avatarId: avatarId ?? undefined,
      });
      await completeEntry();
      return res.data;
    };

    toast.promise(promise(), {
      loading: entryMode === "create" ? "Connecting data source..." : "Joining session...",
      success: (data) => {
        if (data?.wasMadeAdmin) {
          setWasMadeAdmin(true);
          setLoading(false);
          return "Admin account initialized";
        }
        window.location.href = callbackDestination();
        setLoading(false);
        return entryMode === "create" ? "Session created" : "Joined session";
      },
      error: (err) => {
        setLoading(false);
        return {
          message: entryMode === "create" ? "Could not create session" : "Could not join session",
          description: getErrorMessage(err, "Check your credentials"),
        };
      },
      position: 'top-right'
    });
  };

  const handleGuestLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guestName.trim() || effectiveJoinCode.length !== 4) {
      toast.error("Enter your display name and a 4-character session code");
      return;
    }
    setLoading(true);

    const promise = async () => {
      const res = await apiClient.post("/api/auth/guest", {
        username: guestName.trim(),
        sessionCode: effectiveJoinCode,
        avatarId: avatarId ?? undefined,
      });
      return res.data;
    };

    toast.promise(promise(), {
      loading: "Joining session...",
      success: (data) => {
        window.location.href = callbackDestination();
        setLoading(false);
        return `Joined as ${data.user.Name}`;
      },
      error: (err) => {
        setLoading(false);
        return { message: "Failed to join as guest", description: getErrorMessage(err) };
      },
      position: 'top-right'
    });
  };

  const startQuickConnect = async () => {
    setLoading(true);

    const promise = async () => {
      const res = await apiClient.get("/api/auth/quick-connect", {
        params: { serverUrl: providerLock ? undefined : serverUrl }
      });
      const data = res.data;
      if (!data.Code) throw new Error("Quick connect failed");
      return data;
    };

    toast.promise(promise(), {
      loading: "Starting quick connect...",
      success: (data) => {
        setQcCode(data.Code);
        setQcSecret(data.Secret);
        setLoading(false);
        return "Quick connect started";
      },
      error: (err) => {
        setLoading(false);
        return { message: "Quick connect failed to initialize", description: getErrorMessage(err) };
      },
      position: 'top-right'
    });
  };

  const startPlexPinAuth = async () => {
    setLoading(true);

    const promise = async () => {
      const pinData = await createPlexPinClient();
      const authUrl = buildPlexAuthUrl(pinData.code);
      return {
        id: pinData.id,
        code: pinData.code,
        authUrl
      };
    };

    toast.promise(promise(), {
      loading: "Creating Plex PIN...",
      success: (data) => {
        setPlexPinId(data.id);
        setPlexPinCode(data.code);
        setPlexAuthUrl(data.authUrl);
        setLoading(false);
        return "Plex PIN created";
      },
      error: (err) => {
        setLoading(false);
        return { message: "Failed to create Plex PIN", description: getErrorMessage(err) };
      },
      position: 'top-right'
    });
  };

  const handleBack = () => {
    resetTransientAuth();
    setEntryMode("choose");
  };

  const dataSourcePicker = (
    <div className="space-y-2">
      <Label htmlFor="data-source" className="text-sm font-medium">Data source</Label>
      <Select value={selectedProvider} onValueChange={(source) => {
        setSelectedProvider(source);
        setServerUrl("");
        setPassword("");
      }} disabled={loading}>
        <SelectTrigger id="data-source" className="w-full">
          <SelectValue placeholder="Choose a source" />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value={ProviderType.JELLYFIN}>Jellyfin</SelectItem>
          <SelectItem value={ProviderType.LETTERBOXD}>Letterboxd watchlist</SelectItem>
          <SelectItem value={ProviderType.EMBY}>Emby</SelectItem>
          <SelectItem value={ProviderType.PLEX}>Plex</SelectItem>
          <SelectItem value={ProviderType.TMDB}>TMDB</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );

  const providerForm = (intent: "create" | "join") => {
    if (!selectedProvider) return null;
    if (isDisplayNameLogin) {
      return (
        <UniversalView
          isLetterboxd={isLetterboxd}
          providerLock={providerLock}
          watchlistUsername={watchlistUsername}
          setWatchlistUsername={setWatchlistUsername}
          tmdbToken={tmdbToken}
          setTmdbToken={setTmdbToken}
          username={username}
          setUsername={setUsername}
          loading={loading}
          handleLogin={handleLogin}
          intent={intent}
          avatarId={avatarId}
          onAvatarChange={setAvatarId}
          submitDisabled={intent === "join" && effectiveJoinCode.length !== 4}
        />
      );
    }
    return (
      <AuthView
        provider={selectedProvider}
        providerLock={providerLock}
        serverUrl={serverUrl}
        setServerUrl={setServerUrl}
        serverUrlPlaceholder={serverUrlPlaceholder}
        username={username}
        setUsername={setUsername}
        password={password}
        setPassword={setPassword}
        loading={loading}
        handleLogin={handleLogin}
        startQuickConnect={startQuickConnect}
        qcCode={qcCode}
        copied={copied}
        copyToClipboard={copyToClipboard}
        setQcCode={setQcCode}
        hasQuickConnect={capabilities.hasQuickConnect}
        hidePasswordForm={passwordFormHidden({
          hidePasswordLogin,
          hasQuickConnect: capabilities.hasQuickConnect,
          provider: selectedProvider,
        })}
        isExperimental={providerLock ? capabilities.isExperimental : selectedProvider === ProviderType.EMBY}
        startPlexPinAuth={startPlexPinAuth}
        plexPinCode={plexPinCode}
        setPlexPinCode={setPlexPinCode}
        plexAuthUrl={plexAuthUrl}
        submitLabel={intent === "join" ? "Join with my data" : "Create session"}
        submitDisabled={intent === "join" && effectiveJoinCode.length !== 4}
      />
    );
  };

  return (
    <>
      <SecureContextCopyFallback
        open={isFallbackOpen}
        onOpenChange={setIsFallbackOpen}
        title="Quick Connect Code"
        value={qcCode || ""}
      />
      {/* The generated mark, not a hand-drawn logo: ink box on light, inverted box on dark. */}
      <Image src={logoLight} alt="Messer Swipe" width={64} height={64} className="size-16 absolute top-16 dark:hidden" loading="eager" priority />
      <Image src={logoDark} alt="Messer Swipe" width={64} height={64} className="size-16 absolute top-16 hidden dark:block" loading="eager" priority />
      <Card className={cn("w-full border-border bg-card text-card-foreground pt-8", !providerLock ? "max-w-sm" : "max-w-xs")}>
        <CardContent className={cn("transition-all duration-300 h-auto", !providerLock && "px-5")}>
          {wasMadeAdmin ? (
            <AdminInitializedView onContinue={() => {
              window.location.href = callbackDestination();
            }} />
          ) : entryMode === "choose" ? (
            <div className="space-y-4">
              <div className="space-y-1 text-center pb-1">
                <h1 className="text-lg font-semibold">Start a session</h1>
                <p className="text-xs text-muted-foreground">
                  Create a session with your data source, or join one with a code.
                </p>
              </div>
              <Button
                onClick={() => setEntryMode("create")}
                className="w-full h-11 font-semibold"
              >
                <Plus className="size-4" />
                Create a session
              </Button>
              <Button
                onClick={() => setEntryMode("join")}
                variant="outline"
                className="w-full h-11 font-semibold"
              >
                <UserPlus className="size-4" />
                Join a session
              </Button>
            </div>
          ) : entryMode === "create" ? (
            <div className="space-y-4">
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="icon" className="size-7" onClick={handleBack} disabled={loading} aria-label="Back">
                  <ArrowLeft className="size-4" />
                </Button>
                <h1 className="text-sm font-semibold">Create a session</h1>
              </div>
              {!providerLock && dataSourcePicker}
              {!selectedProvider && !providerLock ? (
                <CardDescription>Choose a data source to connect and start your session.</CardDescription>
              ) : providerForm("create")}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="icon" className="size-7" onClick={handleBack} disabled={loading} aria-label="Back">
                  <ArrowLeft className="size-4" />
                </Button>
                <h1 className="text-sm font-semibold">Join a session</h1>
              </div>

              {!sessionCodeParam && (
                <div className="space-y-1.5">
                  <Label htmlFor="session-code" className="text-sm font-medium">Session code</Label>
                  <Input
                    id="session-code"
                    value={guestSessionCode}
                    placeholder="1234"
                    onChange={(e) => setGuestSessionCode(e.target.value.toUpperCase())}
                    className="bg-muted border-input font-mono tracking-widest uppercase"
                    maxLength={4}
                    autoCapitalize="characters"
                    spellCheck={false}
                  />
                </div>
              )}

              <div className="flex items-start justify-between gap-3 rounded-md border border-border bg-muted/30 p-3">
                <div className="space-y-0.5">
                  <Label htmlFor="bring-data" className="text-sm font-medium">Bring my own data source</Label>
                  <p className="text-xs text-muted-foreground">
                    Optional. Add your Jellyfin, Plex, Emby, Letterboxd or TMDB titles to the shared deck.
                  </p>
                </div>
                <Switch
                  id="bring-data"
                  checked={bringData}
                  onCheckedChange={setBringData}
                  disabled={loading}
                  className="mt-0.5 shrink-0"
                />
              </div>

              {!bringData ? (
                <form onSubmit={handleGuestLogin} className="space-y-3">
                  <div className="flex justify-center pb-1">
                    <ProfileAvatarPicker value={avatarId} onChange={setAvatarId} />
                  </div>
                  <CardDescription>Enter a display name to join the session</CardDescription>
                  <Input
                    placeholder="Display name"
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    className="bg-muted border-input"
                    autoFocus
                  />
                  <Button
                    type="submit"
                    className="w-full font-semibold mt-2"
                    disabled={loading || !guestName.trim() || effectiveJoinCode.length !== 4}
                  >
                    {loading ? "Joining..." : "Join session"}
                  </Button>
                  <p className="text-xs text-center text-muted-foreground">
                    Joining without your own source swipes on the deck everyone brings.
                  </p>
                </form>
              ) : (
                <div className="space-y-4">
                  {!providerLock && dataSourcePicker}
                  {!selectedProvider && !providerLock ? (
                    <CardDescription>Choose a data source to bring into the deck.</CardDescription>
                  ) : providerForm("join")}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}
