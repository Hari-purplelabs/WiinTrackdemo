"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowLeftRight,
  Bell,
  BookOpen,
  Building2,
  Calendar,
  Clock,
  Download,
  Inbox,
  Layers,
  LayoutGrid,
  LogOut,
  Menu,
  MessageSquare,
  MoreHorizontal,
  Search,
  Settings,
  Smartphone,
  Sparkles,
  Upload,
  Users,
  X,
} from "lucide-react";
import type {
  AnalyticsData,
  AppSettingsData,
  AuthUser,
  PurchaseOrderItem,
  StyleItem,
  UserItem,
  VendorItem,
} from "@/lib/types";
import { api, getAuthToken, mediaUrl, setAuthToken, setUnauthorizedHandler } from "@/lib/api";
import LoginScreen from "@/components/LoginScreen";
import StylesView from "@/components/StylesView";
import StyleDetailView from "@/components/StyleDetailView";
import DashboardAnalyticsView from "@/components/DashboardAnalyticsView";
import OrderBookView from "@/components/OrderBookView";
import NewPosView from "@/components/NewPosView";
import TeamPerformanceView from "@/components/TeamPerformanceView";
import AssignmentsView from "@/components/AssignmentsView";
import VendorsView from "@/components/VendorsView";
import AlertHistoryView from "@/components/AlertHistoryView";
import SettingsCleanView from "@/components/SettingsCleanView";
import JarvisDrawer from "@/components/JarvisDrawer";
import StaffWorkspaceView from "@/components/StaffWorkspaceView";
import BuyerPoDetailView from "@/components/BuyerPoDetailView";
import VendorDetailView from "@/components/VendorDetailView";
import WaitingExternalView from "@/components/WaitingExternalView";
import NotificationBellPopover from "@/components/NotificationBellPopover";
import ExecutiveCalendarView from "@/components/ExecutiveCalendarView";
import ExportGlobe3D from "@/components/ExportGlobe3D";
import CommsProvider, { useComms } from "@/components/CommsProvider";
import TeamCommsView from "@/components/TeamCommsView";
import WallpaperThemePopover from "@/components/WallpaperThemePopover";
import {
  applyWallpaperTheme,
  DEFAULT_WALLPAPER_THEME,
  loadCachedWallpaperTheme,
  normalizeWallpaperConfig,
  type WallpaperThemeConfig,
} from "@/lib/wallpaperTheme";

type TabKey =
  | "dashboard"
  | "styles"
  | "calendar"
  | "comms"
  | "order_book"
  | "new_pos"
  | "waiting_external"
  | "team"
  | "assignments"
  | "vendors"
  | "alert_history"
  | "settings";

interface NavLocation {
  workspaceMode: "owner" | "staff";
  activeTab: TabKey;
  selectedStyleId: number | null;
  selectedPersonId: number | null;
  selectedBuyerPo: { buyerName: string; poId: number | null } | null;
  selectedVendorId: number | null;
  stageFilter: { key: string; label: string } | null;
  stylesFilter: "all" | "late" | "on_time";
  label: string;
}

const TAB_LABELS: Record<TabKey, string> = {
  dashboard: "Overview",
  styles: "Styles",
  calendar: "Calendar",
  comms: "Messages & Calls",
  order_book: "Order Book",
  new_pos: "PO & Tech Pack Intake",
  waiting_external: "Waiting on Buyer/Lab",
  team: "Team",
  assignments: "Assignments",
  vendors: "Vendors",
  alert_history: "Alert History",
  settings: "Settings",
};

function CommsStateBridge({
  onSync,
}: {
  onSync: (
    unread: number,
    startCall: (peerId: number, peerName?: string, peerPhone?: string, linkedStyleId?: number | null) => Promise<void>
  ) => void;
}) {
  const { totalUnread, startCall } = useComms();
  useEffect(() => {
    onSync(totalUnread, startCall);
  }, [totalUnread, startCall, onSync]);
  return null;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");
}

export default function HomePage() {
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState(true);

  const [workspaceMode, setWorkspaceMode] = useState<"owner" | "staff">("owner");
  const [activeTab, setActiveTab] = useState<TabKey>("dashboard");
  const [selectedStyleId, setSelectedStyleId] = useState<number | null>(null);
  const [selectedPersonId, setSelectedPersonId] = useState<number | null>(null);
  const [selectedBuyerPo, setSelectedBuyerPo] = useState<{ buyerName: string; poId: number | null } | null>(null);
  const [selectedVendorId, setSelectedVendorId] = useState<number | null>(null);
  const [stageFilter, setStageFilter] = useState<{ key: string; label: string } | null>(null);
  const [stylesFilter, setStylesFilter] = useState<"all" | "late" | "on_time">("all");
  const [expandedGlobe, setExpandedGlobe] = useState<{ poId?: number | null; buyerName?: string | null } | null>(null);
  const [commsTarget, setCommsTarget] = useState<{ userId: number; styleId?: number | null } | null>(null);
  const [commsUnread, setCommsUnread] = useState(0);
  const commsStartCallRef = useRef<
    (peerId: number, peerName?: string, peerPhone?: string, linkedStyleId?: number | null) => Promise<void>
  >(async () => {});
  const [wallpaperTheme, setWallpaperTheme] = useState<WallpaperThemeConfig>(DEFAULT_WALLPAPER_THEME);
  const [navHistory, setNavHistory] = useState<NavLocation[]>([]);

  // Apply cached global adaptive wallpaper theme immediately on mount (zero flash across all screens!)
  useEffect(() => {
    const cached = loadCachedWallpaperTheme();
    setWallpaperTheme(cached);
    applyWallpaperTheme(cached, mediaUrl);
  }, []);

  const handleSyncComms = useCallback(
    (
      unread: number,
      startFn: (peerId: number, peerName?: string, peerPhone?: string, linkedStyleId?: number | null) => Promise<void>
    ) => {
      setCommsUnread(unread);
      commsStartCallRef.current = startFn;
    },
    []
  );

  const [selectedStaffId, setSelectedStaffId] = useState<number>(7);
  const selectedStaffIdRef = useRef<number>(7);
  useEffect(() => {
    selectedStaffIdRef.current = selectedStaffId;
  }, [selectedStaffId]);
  const [sortBy, setSortBy] = useState("priority");
  const [stylesPage, setStylesPage] = useState(1);
  const [stylesTotal, setStylesTotal] = useState(0);
  const [stylesTotalPages, setStylesTotalPages] = useState(1);
  const [searchQuery, setSearchQuery] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [styles, setStyles] = useState<StyleItem[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [pendingOrders, setPendingOrders] = useState<PurchaseOrderItem[]>([]);
  const [users, setUsers] = useState<UserItem[]>([]);
  const [vendors, setVendors] = useState<VendorItem[]>([]);
  const [settings, setSettings] = useState<AppSettingsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthUser(null);
      setAuthChecking(false);
    });
    const tok = getAuthToken();
    if (!tok) {
      setAuthChecking(false);
      return;
    }
    api
      .getMe()
      .then((res) => {
        setAuthUser(res.user);
        if (res.user.role === "merchandiser") {
          setWorkspaceMode("staff");
          setSelectedStaffId(res.user.id);
        } else {
          setWorkspaceMode("owner");
          setActiveTab("dashboard");
        }
      })
      .catch(() => {
        setAuthToken(null);
        setAuthUser(null);
      })
      .finally(() => setAuthChecking(false));
  }, []);

  // Cmd+K / Ctrl+K focuses top search cleanly
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
      if (e.key === "Escape") {
        setSearchQuery("");
        searchInputRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const loadAll = useCallback(async () => {
    if (!authUser) return;
    setLoading(true);
    try {
      const isMerch = authUser.role === "merchandiser";
      const [stRes, anRes, poRes, tmRes, vnRes, cfgRes] = await Promise.all([
        api.listStyles({ sort_by: sortBy, status: "active", page: stylesPage, page_size: 100 }),
        isMerch ? Promise.resolve(null) : api.getAnalytics(),
        authUser.role === "owner" ? api.listOrders("pending_verification") : Promise.resolve({ orders: [] }),
        api.listTeam(),
        api.listVendors("All", "", "distance", "asc"),
        api.getSettings(),
      ]);
      setStyles(stRes.styles);
      setStylesTotal(stRes.total);
      setStylesTotalPages(stRes.total_pages);
      setAnalytics(anRes);
      setPendingOrders(poRes.orders);
      setUsers(tmRes.users);
      setVendors(vnRes.vendors);
      setSettings(cfgRes);
      if (cfgRes?.integrations?.theme_wallpaper) {
        const syncedTheme = normalizeWallpaperConfig(cfgRes.integrations.theme_wallpaper);
        setWallpaperTheme(syncedTheme);
        applyWallpaperTheme(syncedTheme, mediaUrl);
      }
      setError("");
      if (authUser.role === "merchandiser") {
        setSelectedStaffId(authUser.id);
      } else {
        const merchList = tmRes.users.filter((u) => u.role === "merchandiser");
        if (merchList.length > 0 && !merchList.some((u) => u.id === selectedStaffIdRef.current)) {
          const preferred = merchList.find((u) => u.name.includes("Ravi")) || merchList[0];
          if (preferred) setSelectedStaffId(preferred.id);
        }
      }
    } catch (e) {
      setError(`Could not reach backend server (${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")})`);
    } finally {
      setLoading(false);
    }
  }, [authUser, sortBy, stylesPage]);

  useEffect(() => {
    if (authUser) loadAll();
  }, [authUser, loadAll]);

  const currentLocationLabel = useCallback((): string => {
    if (selectedStyleId) {
      const st = styles.find((s) => s.id === selectedStyleId);
      return st ? st.style_name : "Style";
    }
    if (selectedVendorId) {
      const vn = vendors.find((v) => v.id === selectedVendorId);
      return vn ? vn.name : "Vendor Record";
    }
    if (selectedBuyerPo) {
      return selectedBuyerPo.buyerName;
    }
    if (workspaceMode === "staff") return "Staff Floor App";
    if (activeTab === "team" && selectedPersonId) {
      const p = users.find((u) => u.id === selectedPersonId);
      return p ? `Team · ${p.name}` : "Team Profile";
    }
    if (activeTab === "styles" && stageFilter) {
      return `Styles · ${stageFilter.label}`;
    }
    return TAB_LABELS[activeTab] || "Overview";
  }, [selectedStyleId, selectedVendorId, selectedBuyerPo, styles, vendors, workspaceMode, activeTab, selectedPersonId, stageFilter, users]);

  const applyLocation = useCallback((loc: NavLocation) => {
    setWorkspaceMode(loc.workspaceMode);
    setActiveTab(loc.activeTab);
    setSelectedStyleId(loc.selectedStyleId);
    setSelectedPersonId(loc.selectedPersonId);
    setSelectedBuyerPo(loc.selectedBuyerPo ?? null);
    setSelectedVendorId(loc.selectedVendorId ?? null);
    setStageFilter(loc.stageFilter ?? null);
    setStylesFilter(loc.stylesFilter);
    setExpandedGlobe(null);
    setMobileMenuOpen(false);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const pushAndNavigate = useCallback(
    (next: Partial<NavLocation>) => {
      const current: NavLocation = {
        workspaceMode,
        activeTab,
        selectedStyleId,
        selectedPersonId,
        selectedBuyerPo,
        selectedVendorId,
        stageFilter,
        stylesFilter,
        label: currentLocationLabel(),
      };
      setNavHistory((prev) => [...prev.slice(-15), current]);
      if (typeof window !== "undefined") {
        window.history.pushState({ wintrackNav: true }, "");
      }
      applyLocation({
        workspaceMode: next.workspaceMode ?? workspaceMode,
        activeTab: next.activeTab ?? activeTab,
        selectedStyleId: next.selectedStyleId !== undefined ? next.selectedStyleId : null,
        selectedPersonId: next.selectedPersonId !== undefined ? next.selectedPersonId : null,
        selectedBuyerPo: next.selectedBuyerPo !== undefined ? next.selectedBuyerPo : null,
        selectedVendorId: next.selectedVendorId !== undefined ? next.selectedVendorId : null,
        stageFilter: next.stageFilter !== undefined ? next.stageFilter : null,
        stylesFilter: next.stylesFilter ?? "all",
        label: "",
      });
    },
    [workspaceMode, activeTab, selectedStyleId, selectedPersonId, selectedBuyerPo, selectedVendorId, stageFilter, stylesFilter, currentLocationLabel, applyLocation]
  );

  const goBack = useCallback(() => {
    setNavHistory((prev) => {
      if (prev.length === 0) {
        setSelectedStyleId(null);
        setSelectedPersonId(null);
        setSelectedBuyerPo(null);
        setSelectedVendorId(null);
        setStageFilter(null);
        return prev;
      }
      const target = prev[prev.length - 1];
      applyLocation(target);
      return prev.slice(0, -1);
    });
  }, [applyLocation]);

  useEffect(() => {
    const onPopState = () => goBack();
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [goBack]);

  const handleLogout = () => {
    setAuthToken(null);
    setAuthUser(null);
    setSelectedStyleId(null);
    setSelectedPersonId(null);
    setSelectedBuyerPo(null);
    setSelectedVendorId(null);
    setStageFilter(null);
    setExpandedGlobe(null);
    setNavHistory([]);
  };

  const searchHits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return styles.filter(
      (s) =>
        s.buyer_name.toLowerCase().includes(q) ||
        s.style_name.toLowerCase().includes(q) ||
        s.po_number.toLowerCase().includes(q) ||
        s.style_code.toLowerCase().includes(q) ||
        (s.pdm_number || "").toLowerCase().includes(q) ||
        (s.effective_merchandiser_name || "").toLowerCase().includes(q)
    );
  }, [searchQuery, styles]);

  if (authChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F6F5F2] text-sm text-[#8C8880]">
        Loading Wiintrack...
      </div>
    );
  }

  if (!authUser) {
    return (
      <LoginScreen
        onAuthenticated={(user) => {
          setAuthUser(user);
          setNavHistory([]);
          if (user.role === "merchandiser") {
            setWorkspaceMode("staff");
            setSelectedStaffId(user.id);
          } else {
            setWorkspaceMode("owner");
            setActiveTab("dashboard");
          }
        }}
      />
    );
  }

  const isOwner = authUser.role === "owner";
  const isManagerOrOwner = authUser.role === "owner" || authUser.role === "manager";
  const prevLocation = navHistory.length > 0 ? navHistory[navHistory.length - 1] : null;

  const openStyle = (styleId: number) => {
    setSearchQuery("");
    setExpandedGlobe(null);
    pushAndNavigate({ selectedStyleId: styleId, selectedPersonId, selectedBuyerPo, selectedVendorId, stageFilter });
  };

  const openGlobe = (poId?: number | null, buyerName?: string | null) => {
    setSearchQuery("");
    setExpandedGlobe({ poId: poId ?? null, buyerName: buyerName ?? null });
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openInAppChat = (userId: number, styleId?: number | null) => {
    setSearchQuery("");
    setExpandedGlobe(null);
    setCommsTarget({ userId, styleId: styleId ?? null });
    pushAndNavigate({
      workspaceMode: "owner",
      activeTab: "comms",
      selectedStyleId: null,
      selectedPersonId: null,
      selectedBuyerPo: null,
      selectedVendorId: null,
      stageFilter: null,
    });
  };

  const startInAppCall = (userId: number, styleId?: number | null) => {
    const u = users.find((x) => x.id === userId);
    commsStartCallRef.current(userId, u?.name, u?.phone, styleId ?? null);
  };

  const openBuyerPo = (buyerName: string, poId: number | null = null) => {
    setSearchQuery("");
    pushAndNavigate({
      workspaceMode: "owner",
      activeTab: "order_book",
      selectedStyleId: null,
      selectedPersonId: null,
      selectedBuyerPo: { buyerName, poId },
      selectedVendorId: null,
      stageFilter: null,
    });
  };

  const openVendor = (vendorId: number) => {
    setSearchQuery("");
    pushAndNavigate({
      workspaceMode: "owner",
      activeTab: "vendors",
      selectedStyleId: null,
      selectedPersonId: null,
      selectedBuyerPo: null,
      selectedVendorId: vendorId,
      stageFilter: null,
    });
  };

  const openStageFilter = (stageKey: string, stageLabel: string) => {
    setSearchQuery("");
    pushAndNavigate({
      workspaceMode: "owner",
      activeTab: "styles",
      selectedStyleId: null,
      selectedPersonId: null,
      selectedBuyerPo: null,
      selectedVendorId: null,
      stageFilter: { key: stageKey, label: stageLabel },
      stylesFilter: "all",
    });
  };

  const openPerson = (userId: number | null) => {
    if (userId === null) {
      goBack();
      return;
    }
    pushAndNavigate({
      workspaceMode: "owner",
      activeTab: "team",
      selectedStyleId: null,
      selectedPersonId: userId,
      selectedBuyerPo: null,
      selectedVendorId: null,
      stageFilter: null,
    });
  };

  const drillToTab = (tab: TabKey, opts?: { stylesFilter?: "all" | "late" | "on_time" }) => {
    if ((tab === "new_pos" || tab === "settings") && !isOwner) return;
    pushAndNavigate({
      workspaceMode: "owner",
      activeTab: tab,
      selectedStyleId: null,
      selectedPersonId: null,
      selectedBuyerPo: null,
      selectedVendorId: null,
      stageFilter: null,
      stylesFilter: opts?.stylesFilter ?? "all",
    });
  };

  const switchSidebarTab = (tab: TabKey) => {
    if ((tab === "new_pos" || tab === "settings") && !isOwner) return;
    setNavHistory([]);
    applyLocation({
      workspaceMode: "owner",
      activeTab: tab,
      selectedStyleId: null,
      selectedPersonId: null,
      selectedBuyerPo: null,
      selectedVendorId: null,
      stageFilter: null,
      stylesFilter: "all",
      label: TAB_LABELS[tab],
    });
  };

  const primaryNav: Array<{
    key: TabKey;
    label: string;
    icon: React.ReactNode;
    count?: number;
    countTone?: "orange" | "red";
    ownerOnly?: boolean;
  }> = [
    { key: "dashboard", label: "Overview", icon: <LayoutGrid className="h-[17px] w-[17px]" /> },
    {
      key: "styles",
      label: "Styles",
      icon: <Layers className="h-[17px] w-[17px]" />,
      count: analytics?.summary.late_styles || 0,
      countTone: "red",
    },
    { key: "calendar", label: "Calendar", icon: <Calendar className="h-[17px] w-[17px]" /> },
    {
      key: "comms",
      label: "Messages & Calls",
      icon: <MessageSquare className="h-[17px] w-[17px]" />,
      count: commsUnread,
      countTone: "orange",
    },
    { key: "order_book", label: "Order Book", icon: <BookOpen className="h-[17px] w-[17px]" /> },
    {
      key: "new_pos",
      label: "New POs",
      icon: <Inbox className="h-[17px] w-[17px]" />,
      count: pendingOrders.length,
      countTone: "orange",
      ownerOnly: true,
    },
  ];

  const opsNav: Array<{ key: TabKey; label: string; icon: React.ReactNode; ownerOnly?: boolean }> = [
    { key: "waiting_external", label: "Waiting on Buyer/Lab", icon: <Clock className="h-[17px] w-[17px]" /> },
    { key: "team", label: "Team", icon: <Users className="h-[17px] w-[17px]" /> },
    { key: "assignments", label: "Assignments", icon: <ArrowLeftRight className="h-[17px] w-[17px]" /> },
    { key: "vendors", label: "Vendors", icon: <Building2 className="h-[17px] w-[17px]" /> },
    { key: "alert_history", label: "Alert History", icon: <Bell className="h-[17px] w-[17px]" /> },
    { key: "settings", label: "Settings", icon: <Settings className="h-[17px] w-[17px]" />, ownerOnly: true },
  ];

  const visiblePrimaryNav = primaryNav.filter((item) => !item.ownerOnly || isOwner);
  const visibleOpsNav = opsNav.filter((item) => !item.ownerOnly || isOwner);
  const allMobileNav = [...visiblePrimaryNav, ...visibleOpsNav];
  const showUniversalBackBar =
    Boolean(prevLocation) &&
    !selectedStyleId &&
    !selectedBuyerPo &&
    !selectedVendorId &&
    !(activeTab === "team" && selectedPersonId);

  return (
    <CommsProvider currentUserId={authUser.id} onOpenStyle={openStyle}>
      <CommsStateBridge onSync={handleSyncComms} />
    <div className="flex min-h-screen bg-transparent text-[#161514]">
      {/* Pure White Novaire-Style Sticky Left Sidebar */}
      <aside className="wt-glass-sidebar sticky top-0 hidden h-screen w-[238px] shrink-0 flex-col lg:flex">
        {/* Official Wiintrack Exports Brand Header */}
        <div className="flex h-16 items-center gap-3 border-b border-[#F3F1EC] px-4">
          <img
            src="/wiintrack-logo.png"
            alt="Wiintrack Exports"
            className="h-10 w-auto shrink-0 object-contain"
          />
          <div className="min-w-0">
            <div className="truncate text-[13px] font-bold tracking-[-0.02em] text-[#161514]">
              {settings?.company_name || "Wiintrack Exports"}
            </div>
            <div className="text-[10px] font-medium text-[#8C8880]">Merchandising Ops</div>
          </div>
        </div>

        {/* Clean Executive / Staff App Switcher */}
        {isManagerOrOwner && (
          <div className="px-4 pt-4">
            <div className="grid grid-cols-2 rounded-xl bg-[#F6F5F2] p-1 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => {
                  setNavHistory([]);
                  setWorkspaceMode("owner");
                  setSelectedStyleId(null);
                  setSelectedBuyerPo(null);
                  setSelectedVendorId(null);
                }}
                className={`rounded-lg py-1.5 transition ${
                  workspaceMode === "owner"
                    ? "bg-white text-[#161514] shadow-[0_1px_3px_rgba(0,0,0,0.06)]"
                    : "text-[#8C8880] hover:text-[#161514]"
                }`}
              >
                {isOwner ? "Executive" : "Manager"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setNavHistory([]);
                  setWorkspaceMode("staff");
                  setSelectedStyleId(null);
                }}
                className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 transition ${
                  workspaceMode === "staff"
                    ? "bg-gradient-to-b from-[#EC7340] to-[#CE5224] text-white shadow-xs"
                    : "text-[#8C8880] hover:text-[#161514]"
                }`}
              >
                <Smartphone className="h-3 w-3" />
                Staff App
              </button>
            </div>
          </div>
        )}

        {/* Navigation Links */}
        <nav className="flex-1 overflow-y-auto px-3 py-4">
          {workspaceMode === "owner" && isManagerOrOwner ? (
            <div className="space-y-5">
              <div className="space-y-0.5">
                {visiblePrimaryNav.map((item) => {
                  const active = activeTab === item.key && !selectedStyleId && !selectedVendorId;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => switchSidebarTab(item.key)}
                      className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-[13px] transition ${
                        active
                          ? "bg-[#FFF3EC] font-semibold text-[#D45628]"
                          : "font-medium text-[#64615B] hover:bg-[#F7F6F3] hover:text-[#161514]"
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <span className={active ? "text-[#DC5F30]" : "text-[#9A968E]"}>{item.icon}</span>
                        {item.label}
                      </span>
                      {item.count != null && item.count > 0 && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                            item.countTone === "red"
                              ? "bg-[#FBF1F0] text-[#9E4742]"
                              : "bg-[#FFE7DA] text-[#C25427]"
                          }`}
                        >
                          {item.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="border-t border-[#F3F1EC] pt-4">
                <div className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-wider text-[#A7A39A]">
                  Operations
                </div>
                <div className="space-y-0.5">
                  {visibleOpsNav.map((item) => {
                    const active = activeTab === item.key && !selectedStyleId;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => switchSidebarTab(item.key)}
                        className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-[13px] transition ${
                          active
                            ? "bg-[#FFF3EC] font-semibold text-[#D45628]"
                            : "font-medium text-[#64615B] hover:bg-[#F7F6F3] hover:text-[#161514]"
                        }`}
                      >
                        <span className="flex items-center gap-2.5">
                          <span className={active ? "text-[#DC5F30]" : "text-[#9A968E]"}>{item.icon}</span>
                          {item.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3 px-2 pt-1 text-xs text-[#64615B]">
              <p className="leading-relaxed">
                Signed in as <strong className="text-[#161514]">{authUser.name}</strong> ({authUser.role}).
                {isManagerOrOwner
                  ? " Previewing the mobile-first Staff Floor App."
                  : " Showing your active styles, parallel sampling tasks, and alerts."}
              </p>
              {isManagerOrOwner && (
                <button
                  type="button"
                  onClick={() => {
                    setNavHistory([]);
                    setWorkspaceMode("owner");
                    setSelectedStyleId(null);
                  }}
                  className="w-full rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] px-3 py-2.5 text-left font-semibold text-[#DC5F30] transition hover:border-[#DC5F30]/50"
                >
                  ← Back to {isOwner ? "Executive" : "Manager"} View
                </button>
              )}
            </div>
          )}
        </nav>

        {/* Signature Dark Ambient-Glow Card (CEO/Owner Intake only!) */}
        {isOwner && (
          <div className="px-3.5 pb-4">
            <div className="wt-dark-glow rounded-[18px] p-4 text-white shadow-[0_12px_28px_rgba(20,18,15,0.16)]">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#F7B99D]">
                  <Activity className="h-3.5 w-3.5" />
                  {analytics?.scheduler?.running ? "Auto-Checks Live" : "Standby"}
                </span>
                <span className="h-2 w-2 rounded-full bg-[#4ADE80] shadow-[0_0_8px_#4ADE80]" />
              </div>
              <div className="mt-2 text-[13px] font-semibold leading-snug text-white">
                Intake PO or Tech Pack
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-white/60">
                Auto-repairs PDFs, splits multi-style WavePLM &amp; links Woolworth artwork.
              </p>
              <button
                type="button"
                onClick={() => switchSidebarTab("new_pos")}
                className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] py-2 text-xs font-semibold text-white shadow-[0_4px_12px_rgba(220,95,48,0.35)] transition hover:brightness-110"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload PDF / PDM
              </button>
            </div>
          </div>
        )}
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Subtle Frosted Glass Sticky Top Utility Bar */}
        <header className="wt-glass-topbar sticky top-0 z-30 flex h-16 items-center justify-between gap-4 px-4 sm:px-7">
          <div className="flex items-center gap-2 lg:hidden">
            {isManagerOrOwner && (
              <button
                type="button"
                onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                className="rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] p-2 text-[#161514]"
              >
                {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
              </button>
            )}
            <img
              src="/wiintrack-logo.png"
              alt="Wiintrack Exports"
              className="h-8 w-auto object-contain"
            />
            <span className="text-sm font-bold tracking-tight text-[#161514]">Wiintrack</span>
          </div>

          {/* Search Pill with ⌘K badge */}
          <div className="relative w-full max-w-[380px]">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9A968E]" />
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search styles, buyers, POs, PDM..."
              className="w-full rounded-xl border border-[#ECEAE4] bg-[#F6F5F2]/80 py-2 pl-10 pr-12 text-xs text-[#161514] placeholder-[#9A968E] outline-none transition focus:border-[#DC5F30]/60 focus:bg-white focus:ring-4 focus:ring-[#DC5F30]/10"
            />
            <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md border border-[#E5E2DA] bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#9A968E]">
              ⌘K
            </span>

            {searchHits.length > 0 && (
              <div className="wt-glass-pill absolute left-0 right-0 top-12 z-40 rounded-2xl p-2">
                {searchHits.slice(0, 7).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => openStyle(s.id)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left text-xs transition hover:bg-white/80"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {s.thumbnail_url ? (
                        <div className="wt-garment-frame flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg p-0.5">
                          <img
                            src={mediaUrl(s.thumbnail_url)}
                            alt={s.style_name}
                            className="h-full w-full object-contain"
                          />
                        </div>
                      ) : (
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#FFF3EC] text-[10px] font-bold text-[#DC5F30]">
                          {s.buyer_name.slice(0, 2).toUpperCase()}
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[#161514]">
                          {s.style_name}
                        </div>
                        <div className="truncate text-[11px] text-[#8C8880]">
                          {s.buyer_name} · PO {s.po_number} · {s.effective_merchandiser_name || "Unassigned"}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        s.schedule_state === "late"
                          ? "bg-[#FBF1F0] text-[#9E4742]"
                          : "bg-[#EDF3EE] text-[#3F6951]"
                      }`}
                    >
                      {s.schedule_summary}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Right Utility Controls */}
          <div className="flex items-center gap-2">
            {isManagerOrOwner && workspaceMode === "owner" && (
              <a
                href={api.excelDownloadUrl()}
                title="Download Live Style-Level Excel Tracker"
                className="hidden items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white px-3 py-1.5 text-xs font-medium text-[#5B5852] transition hover:border-[#DC5F30]/50 hover:text-[#DC5F30] md:inline-flex"
              >
                <Download className="h-3.5 w-3.5" />
                Excel
              </a>
            )}

            <WallpaperThemePopover
              theme={wallpaperTheme}
              canPersistGlobal={isOwner}
              onChangeTheme={setWallpaperTheme}
            />

            {isManagerOrOwner && (
              <NotificationBellPopover
                isOwner={isOwner}
                onOpenStyle={openStyle}
                onOpenAlertHistory={() => drillToTab("alert_history")}
              />
            )}

            {isManagerOrOwner && (
              <button
                type="button"
                onClick={() => {
                  setNavHistory([]);
                  setWorkspaceMode(workspaceMode === "owner" ? "staff" : "owner");
                  setSelectedStyleId(null);
                  setSelectedBuyerPo(null);
                  setSelectedVendorId(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] px-2.5 py-1.5 text-xs font-semibold text-[#161514] lg:hidden"
              >
                <Smartphone className="h-3.5 w-3.5 text-[#DC5F30]" />
                {workspaceMode === "owner" ? "Staff" : isOwner ? "Exec" : "Mgr"}
              </button>
            )}

            {/* User Avatar Pill */}
            <div className="flex items-center gap-2.5 rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] py-1 pl-1.5 pr-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#F0804B] to-[#C84E21] text-[11px] font-bold text-white">
                {initials(authUser.name)}
              </div>
              <div className="hidden min-w-0 sm:block">
                <div className="truncate text-xs font-semibold leading-tight text-[#161514]">
                  {authUser.name.replace(/\s*\(Owner\)\s*$/i, "")}
                </div>
                <div className="text-[10px] leading-tight text-[#8C8880]">
                  {authUser.role === "owner" ? "CEO / Owner" : authUser.role === "manager" ? "Team Manager" : "Merchandiser"}
                </div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title="Sign out"
                className="ml-1 flex h-7 w-7 items-center justify-center rounded-lg text-[#8C8880] transition hover:bg-white hover:text-[#DC5F30]"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </header>

        {/* Mobile Drawer */}
        {mobileMenuOpen && isManagerOrOwner && (
          <div className="border-b border-[#ECEAE4] bg-white p-3 shadow-sm lg:hidden">
            <div className="grid grid-cols-3 gap-1.5">
              {allMobileNav.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => switchSidebarTab(item.key)}
                  className={`flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium ${
                    activeTab === item.key && workspaceMode === "owner"
                      ? "bg-[#FFF3EC] font-semibold text-[#D45628]"
                      : "text-[#5B5852]"
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 pb-24 pt-6 sm:px-7 lg:pb-8">
          {/* Contextual Back Breadcrumb */}
          {showUniversalBackBar && prevLocation && !expandedGlobe && (
            <div className="mb-5 flex items-center gap-2">
              <button
                type="button"
                onClick={goBack}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#161514] shadow-xs transition hover:border-[#DC5F30]/60 hover:text-[#DC5F30]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to {prevLocation.label}
              </button>
              <span className="text-xs text-[#C5C1B8]">/</span>
              <span className="text-xs font-medium text-[#8C8880]">{currentLocationLabel()}</span>
            </div>
          )}

          {error && (
            <div className="mb-6 rounded-2xl border border-[#E7C7C4] bg-[#FBF1F0] p-4 text-sm text-[#9E4742]">
              {error}
            </div>
          )}

          {loading && styles.length === 0 ? (
            <div className="py-24 text-center text-sm text-[#8C8880]">Loading Wiintrack workspace...</div>
          ) : expandedGlobe ? (
            <ExportGlobe3D
              mode="expanded"
              routes={analytics?.global_routes || []}
              initialPoId={expandedGlobe.poId ?? null}
              initialBuyer={expandedGlobe.buyerName ?? null}
              onBack={() => setExpandedGlobe(null)}
              onOpenBuyer={(bn, pid) => {
                setExpandedGlobe(null);
                openBuyerPo(bn, pid);
              }}
            />
          ) : selectedStyleId ? (
            <StyleDetailView
              styleId={selectedStyleId}
              actorId={workspaceMode === "staff" ? selectedStaffId : authUser.id}
              canManage={isManagerOrOwner}
              isOwner={isOwner}
              vendors={vendors}
              settings={settings}
              backLabel={
                prevLocation
                  ? `Back to ${prevLocation.label}`
                  : workspaceMode === "staff"
                  ? "Back to My Tasks"
                  : "Back to Styles"
              }
              onBack={goBack}
              onStartInAppCall={startInAppCall}
              onOpenInAppChat={openInAppChat}
              onRefreshParent={loadAll}
            />
          ) : selectedVendorId ? (
            <VendorDetailView
              vendorId={selectedVendorId}
              backLabel={prevLocation ? `Back to ${prevLocation.label}` : "Back to Vendors"}
              onBack={goBack}
              onOpenStyle={openStyle}
            />
          ) : selectedBuyerPo ? (
            <BuyerPoDetailView
              buyerName={selectedBuyerPo.buyerName}
              initialPoId={selectedBuyerPo.poId}
              canPin={isManagerOrOwner}
              currentUserId={authUser.id}
              isOwner={isOwner}
              globalRoutes={analytics?.global_routes || []}
              backLabel={prevLocation ? `Back to ${prevLocation.label}` : "Back to Order Book"}
              onBack={goBack}
              onOpenStyle={openStyle}
              onOpenGlobe={openGlobe}
              onRefreshParent={loadAll}
            />
          ) : workspaceMode === "staff" || !isManagerOrOwner ? (
            <StaffWorkspaceView
              users={users}
              styles={styles}
              selectedStaffId={selectedStaffId}
              canSwitchStaff={isManagerOrOwner}
              onSelectStaff={setSelectedStaffId}
              settings={settings}
              onOpenStyle={openStyle}
              onRefreshParent={loadAll}
            />
          ) : (
            <>
              {activeTab === "dashboard" && analytics && (
                <DashboardAnalyticsView
                  data={analytics}
                  styles={styles}
                  ownerId={authUser.id}
                  isOwner={isOwner}
                  onOpenStyle={openStyle}
                  onOpenPerson={openPerson}
                  onOpenVendor={openVendor}
                  onOpenStage={openStageFilter}
                  onOpenGlobe={openGlobe}
                  onGoToTab={(t, filter) => drillToTab(t as TabKey, filter ? { stylesFilter: filter } : undefined)}
                  onRefresh={loadAll}
                />
              )}
              {activeTab === "calendar" && (
                <ExecutiveCalendarView
                  onOpenStyle={openStyle}
                  onOpenBuyer={openBuyerPo}
                  onOpenGlobe={openGlobe}
                />
              )}
              {activeTab === "comms" && (
                <TeamCommsView
                  currentUserId={authUser.id}
                  styles={styles}
                  initialTargetUserId={commsTarget?.userId ?? null}
                  initialStyleId={commsTarget?.styleId ?? null}
                  onOpenStyle={openStyle}
                  onRefreshParent={loadAll}
                />
              )}
              {activeTab === "styles" && (
                <StylesView
                  styles={styles}
                  users={users}
                  total={stylesTotal}
                  page={stylesPage}
                  totalPages={stylesTotalPages}
                  sortBy={sortBy}
                  initialFilter={stylesFilter}
                  stageFilter={stageFilter}
                  riskRowTints={Boolean(settings?.integrations?.style_risk_row_tints)}
                  canPin={isManagerOrOwner}
                  isOwner={isOwner}
                  onClearStageFilter={() => setStageFilter(null)}
                  onChangePage={setStylesPage}
                  onChangeSort={(s) => {
                    setSortBy(s);
                    setStylesPage(1);
                  }}
                  onOpenStyle={openStyle}
                  onRefresh={loadAll}
                />
              )}
              {activeTab === "order_book" && (
                <OrderBookView
                  isOwner={isOwner}
                  users={users}
                  onOpenStyle={openStyle}
                  onOpenBuyer={openBuyerPo}
                  onRefresh={loadAll}
                />
              )}
              {activeTab === "new_pos" && isOwner && (
                <NewPosView
                  pendingOrders={pendingOrders}
                  users={users}
                  ownerId={authUser.id}
                  isOwner={isOwner}
                  onRefresh={loadAll}
                />
              )}
              {activeTab === "waiting_external" && (
                <WaitingExternalView onOpenStyle={openStyle} />
              )}
              {activeTab === "team" && (
                <TeamPerformanceView
                  users={users}
                  selectedPersonId={selectedPersonId}
                  backLabel={prevLocation ? `Back to ${prevLocation.label}` : "Back to Team"}
                  onSelectPerson={openPerson}
                  onOpenStyle={openStyle}
                />
              )}
              {activeTab === "assignments" && (
                <AssignmentsView
                  users={users}
                  styles={styles}
                  ownerId={authUser.id}
                  isOwner={isOwner}
                  onOpenStyle={openStyle}
                  onRefresh={loadAll}
                />
              )}
              {activeTab === "vendors" && (
                <VendorsView
                  categories={
                    settings?.vendor_categories || [
                      "Knitting",
                      "Dyeing",
                      "Printing",
                      "Embroidery",
                      "Compacting/Finishing",
                      "Washing",
                      "Trims & Labels",
                      "Testing Labs",
                      "Courier",
                    ]
                  }
                  canAdd={isManagerOrOwner}
                  onOpenStyle={openStyle}
                  onOpenVendor={openVendor}
                  onRefreshParent={loadAll}
                />
              )}
              {activeTab === "alert_history" && (
                <AlertHistoryView users={users} onOpenStyle={openStyle} onRefreshParent={loadAll} />
              )}
              {activeTab === "settings" && settings && isOwner && (
                <SettingsCleanView
                  settings={settings}
                  wallpaperTheme={wallpaperTheme}
                  onChangeWallpaperTheme={setWallpaperTheme}
                  onUpdated={(next) => setSettings(next)}
                  onRefreshParent={loadAll}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Native Mobile-First Frosted Liquid Glass Bottom Navigation Bar (< 1024px) */}
      {isManagerOrOwner && workspaceMode === "owner" && (
        <nav
          aria-label="Mobile navigation"
          className="wt-mobile-bottom-nav fixed bottom-0 inset-x-0 z-30 grid grid-cols-5 px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] lg:hidden"
        >
          {(
            [
              { key: "dashboard" as TabKey, label: "Overview", icon: <LayoutGrid className="h-[18px] w-[18px]" /> },
              {
                key: "styles" as TabKey,
                label: "Styles",
                icon: <Layers className="h-[18px] w-[18px]" />,
                badge: analytics?.summary.late_styles || 0,
              },
              { key: "calendar" as TabKey, label: "Calendar", icon: <Calendar className="h-[18px] w-[18px]" /> },
              { key: "order_book" as TabKey, label: "Orders", icon: <BookOpen className="h-[18px] w-[18px]" /> },
            ]
          ).map((item) => {
            const isAct = activeTab === item.key && !selectedStyleId && !selectedBuyerPo && !selectedVendorId && !expandedGlobe;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => switchSidebarTab(item.key)}
                className={`relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1 text-[10px] font-semibold transition ${
                  isAct ? "text-[#DC5F30]" : "text-[#6E6A63]"
                }`}
              >
                <span className="relative">
                  {item.icon}
                  {item.badge != null && item.badge > 0 && (
                    <span className="absolute -right-2 -top-1 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[#B83A34] px-1 text-[8.5px] font-bold text-white">
                      {item.badge}
                    </span>
                  )}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className={`flex flex-col items-center justify-center gap-0.5 rounded-xl py-1 text-[10px] font-semibold transition ${
              mobileMenuOpen ? "text-[#DC5F30]" : "text-[#6E6A63]"
            }`}
          >
            <MoreHorizontal className="h-[18px] w-[18px]" />
            <span>More</span>
          </button>
        </nav>
      )}

      {/* AI Assistant: CEO gets full Jarvis (Voice + Actions + Radar); Managers & Staff get Text-Only Wiintrack Assistant */}
      <JarvisDrawer
        mode={isOwner && workspaceMode === "owner" ? "ceo" : "staff"}
        ownerName={authUser.name}
        hasBottomFloatingBar={Boolean(selectedStyleId)}
        onOpenStyle={openStyle}
        onOpenBuyer={openBuyerPo}
        onOpenVendor={openVendor}
        onOpenPerson={(uid) => openPerson(uid)}
        onStartInAppCall={startInAppCall}
        onOpenInAppChat={openInAppChat}
        onRefreshParent={loadAll}
      />
    </div>
    </CommsProvider>
  );
}
