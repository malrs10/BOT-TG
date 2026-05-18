import { useState } from "react";
import { 
  useListUsers, 
  useApproveUser, 
  useRejectUser, 
  useDeleteUser,
  getListUsersQueryKey,
  getGetDashboardStatsQueryKey
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Check, X, Trash2, Loader2 } from "lucide-react";
import { format } from "date-fns";

type StatusTab = "all" | "pending" | "approved" | "rejected";

export default function Users() {
  const [tab, setTab] = useState<StatusTab>("all");
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const queryParams = tab === "all" ? {} : { status: tab as any };
  const { data: users, isLoading } = useListUsers(queryParams);

  const approveMutation = useApproveUser();
  const rejectMutation = useRejectUser();
  const deleteMutation = useDeleteUser();

  const invalidateQueries = () => {
    queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetDashboardStatsQueryKey() });
  };

  const handleApprove = (id: number) => {
    approveMutation.mutate({ id }, {
      onSuccess: () => {
        toast({ title: "User approved" });
        invalidateQueries();
      }
    });
  };

  const handleReject = (id: number) => {
    rejectMutation.mutate({ id }, {
      onSuccess: () => {
        toast({ title: "User rejected" });
        invalidateQueries();
      }
    });
  };

  const handleDelete = (id: number) => {
    if (!window.confirm("Are you sure you want to delete this user?")) return;
    deleteMutation.mutate({ id }, {
      onSuccess: () => {
        toast({ title: "User deleted" });
        invalidateQueries();
      }
    });
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "pending": return <Badge variant="outline" className="bg-amber-500/10 text-amber-600 border-amber-500/20">Pending</Badge>;
      case "approved": return <Badge variant="outline" className="bg-emerald-500/10 text-emerald-600 border-emerald-500/20">Approved</Badge>;
      case "rejected": return <Badge variant="outline" className="bg-destructive/10 text-destructive border-destructive/20">Rejected</Badge>;
      default: return <Badge variant="outline">{status}</Badge>;
    }
  };

  return (
    <div className="p-6 lg:p-8 space-y-6 max-w-7xl mx-auto flex flex-col h-[calc(100vh-4rem)]">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 shrink-0">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-foreground">Users</h1>
          <p className="text-muted-foreground mt-1">Manage Telegram bot users and access requests.</p>
        </div>
      </div>

      <div className="flex flex-col flex-1 min-h-0 overflow-hidden space-y-4">
        <Tabs value={tab} onValueChange={(v) => setTab(v as StatusTab)} className="w-full shrink-0">
          <TabsList className="bg-muted/50 border border-border/50">
            <TabsTrigger value="all">All Users</TabsTrigger>
            <TabsTrigger value="pending" className="data-[state=active]:bg-amber-500/10 data-[state=active]:text-amber-700 data-[state=active]:dark:text-amber-400">Pending</TabsTrigger>
            <TabsTrigger value="approved" className="data-[state=active]:bg-emerald-500/10 data-[state=active]:text-emerald-700 data-[state=active]:dark:text-emerald-400">Approved</TabsTrigger>
            <TabsTrigger value="rejected" className="data-[state=active]:bg-destructive/10 data-[state=active]:text-destructive">Rejected</TabsTrigger>
          </TabsList>
        </Tabs>

        <Card className="flex-1 overflow-hidden border-border/50 shadow-sm flex flex-col">
          <div className="overflow-auto flex-1 relative">
            {isLoading ? (
              <div className="absolute inset-0 flex items-center justify-center bg-background/50">
                <Loader2 className="w-8 h-8 animate-spin text-primary" />
              </div>
            ) : (
              <Table>
                <TableHeader className="bg-muted/50 sticky top-0 z-10 backdrop-blur-sm">
                  <TableRow>
                    <TableHead className="w-[120px] font-mono text-xs">TELEGRAM ID</TableHead>
                    <TableHead>USER</TableHead>
                    <TableHead>BOT</TableHead>
                    <TableHead>STATUS</TableHead>
                    <TableHead>JOINED</TableHead>
                    <TableHead className="text-right">ACTIONS</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users?.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="h-32 text-center text-muted-foreground">
                        No users found.
                      </TableCell>
                    </TableRow>
                  ) : (
                    users?.map((user) => (
                      <TableRow key={user.id} className={user.status === "pending" ? "bg-amber-500/5 hover:bg-amber-500/10" : ""}>
                        <TableCell className="font-mono text-xs text-muted-foreground">{user.telegramId}</TableCell>
                        <TableCell>
                          <div className="font-medium text-foreground">
                            {user.firstName} {user.lastName}
                          </div>
                          {user.username && <div className="text-sm text-muted-foreground">@{user.username}</div>}
                        </TableCell>
                        <TableCell className="text-muted-foreground">{user.botName || "—"}</TableCell>
                        <TableCell>{getStatusBadge(user.status)}</TableCell>
                        <TableCell className="text-muted-foreground text-sm">
                          {format(new Date(user.createdAt), "MMM d, yyyy")}
                        </TableCell>
                        <TableCell className="text-right space-x-2">
                          {user.status === "pending" && (
                            <>
                              <Button 
                                size="sm" 
                                variant="outline" 
                                className="h-8 bg-emerald-500/10 text-emerald-600 border-emerald-500/20 hover:bg-emerald-500/20"
                                onClick={() => handleApprove(user.id)}
                                disabled={approveMutation.isPending}
                              >
                                <Check className="w-4 h-4 mr-1" /> Approve
                              </Button>
                              <Button 
                                size="sm" 
                                variant="outline" 
                                className="h-8 bg-destructive/10 text-destructive border-destructive/20 hover:bg-destructive/20 hover:text-destructive"
                                onClick={() => handleReject(user.id)}
                                disabled={rejectMutation.isPending}
                              >
                                <X className="w-4 h-4 mr-1" /> Reject
                              </Button>
                            </>
                          )}
                          {(user.status === "approved" || user.status === "rejected") && (
                            <Button 
                              size="sm" 
                              variant="ghost" 
                              className="h-8 w-8 p-0 text-destructive hover:text-destructive hover:bg-destructive/10"
                              onClick={() => handleDelete(user.id)}
                              disabled={deleteMutation.isPending}
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
