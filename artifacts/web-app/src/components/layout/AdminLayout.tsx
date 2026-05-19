import React, { useState } from "react";
import { Link, useLocation } from "wouter";
import { LayoutDashboard, Users, Bot, Wrench, Settings, Menu, LogOut, Send } from "lucide-react";
import { useAdminLogout, useGetMe } from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";

const navItems = [
  { href: "/admin", icon: LayoutDashboard, label: "Dashboard" },
  { href: "/admin/users", icon: Users, label: "Users" },
  { href: "/admin/bots", icon: Bot, label: "Bots" },
  { href: "/admin/tools", icon: Wrench, label: "Tool Sessions" },
  { href: "/admin/broadcast", icon: Send, label: "Broadcast" },
  { href: "/admin/settings", icon: Settings, label: "Settings" },
];

export function AdminLayout({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = useLocation();
  const { toast } = useToast();
  const { data: user } = useGetMe();
  const logout = useAdminLogout();

  const handleLogout = () => {
    logout.mutate(undefined, {
      onSuccess: () => {
        setLocation("/");
        toast({ title: "Logged out successfully" });
      },
    });
  };

  const NavLinks = () => (
    <div className="flex flex-col gap-1 w-full mt-4">
      {navItems.map((item) => {
        const Icon = item.icon;
        const isActive = location === item.href || (item.href !== "/admin" && location.startsWith(item.href));
        return (
          <Link
            key={item.href}
            href={item.href}
            className={`flex items-center gap-3 px-3 py-2.5 rounded-md transition-colors text-sm font-medium ${
              isActive 
                ? "bg-sidebar-primary/10 text-sidebar-primary font-semibold" 
                : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground"
            }`}
          >
            <Icon className={`w-4 h-4 ${isActive ? "text-sidebar-primary" : "text-sidebar-foreground/50"}`} />
            {item.label}
          </Link>
        );
      })}
    </div>
  );

  return (
    <div className="flex min-h-[100dvh] w-full bg-background overflow-hidden">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex flex-col w-64 border-r border-sidebar-border bg-sidebar shrink-0">
        <div className="h-16 flex items-center px-6 border-b border-sidebar-border shrink-0">
          <div className="flex items-center gap-2 text-sidebar-foreground">
            <Bot className="w-6 h-6 text-sidebar-primary" />
            <span className="font-bold tracking-tight text-lg">Premium Tools Panel</span>
          </div>
        </div>
        <div className="flex-1 px-4 py-4 overflow-y-auto">
          <NavLinks />
        </div>
        <div className="p-4 border-t border-sidebar-border shrink-0">
          <div className="flex items-center gap-3 px-3 py-2 text-sm text-sidebar-foreground">
            <Avatar className="w-8 h-8 rounded-md bg-sidebar-primary/20 text-sidebar-primary border border-sidebar-primary/20">
              <AvatarFallback className="bg-transparent rounded-md">{user?.username?.[0]?.toUpperCase() || "A"}</AvatarFallback>
            </Avatar>
            <div className="flex-1 overflow-hidden">
              <p className="font-medium truncate">{user?.username || "Admin"}</p>
            </div>
            <Button variant="ghost" size="icon" className="h-8 w-8 text-sidebar-foreground/50 hover:text-sidebar-foreground hover:bg-sidebar-accent" onClick={handleLogout} data-testid="button-logout">
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0">
        <header className="h-16 flex items-center justify-between px-4 lg:px-8 border-b bg-card shrink-0">
          <div className="flex items-center gap-4 lg:hidden">
            <Sheet>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="-ml-2">
                  <Menu className="w-5 h-5" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="w-72 bg-sidebar border-r-sidebar-border p-0 flex flex-col">
                <div className="h-16 flex items-center px-6 border-b border-sidebar-border shrink-0">
                  <div className="flex items-center gap-2 text-sidebar-foreground">
                    <Bot className="w-6 h-6 text-sidebar-primary" />
                    <span className="font-bold tracking-tight text-lg">Premium Tools Panel</span>
                  </div>
                </div>
                <div className="flex-1 px-4 py-4 overflow-y-auto">
                  <NavLinks />
                </div>
                <div className="p-4 border-t border-sidebar-border shrink-0">
                  <Button variant="outline" className="w-full justify-start gap-2 bg-sidebar-accent/50 border-sidebar-border text-sidebar-foreground hover:bg-sidebar-accent" onClick={handleLogout}>
                    <LogOut className="w-4 h-4" />
                    Logout
                  </Button>
                </div>
              </SheetContent>
            </Sheet>
            <div className="flex items-center gap-2 text-foreground font-bold">
              <Bot className="w-5 h-5 text-primary" />
              <span>Premium Tools Panel</span>
            </div>
          </div>
          
          <div className="hidden lg:flex flex-1" />
          
          {/* Topbar Right */}
          <div className="flex items-center gap-4">
            <span className="text-sm font-medium text-muted-foreground hidden sm:block">
              {new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
            </span>
          </div>
        </header>

        <div className="flex-1 overflow-auto bg-background/50">
          {children}
        </div>
      </main>
    </div>
  );
}
