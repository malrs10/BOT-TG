import { useListToolSessions } from "@workspace/api-client-react";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Loader2, Terminal, CheckCircle2, XCircle, Clock } from "lucide-react";
import { format } from "date-fns";

export default function Tools() {
  const { data: sessions, isLoading } = useListToolSessions();

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "running": 
        return (
          <Badge variant="outline" className="bg-primary/10 text-primary border-primary/20 flex items-center gap-1.5 w-fit">
            <Loader2 className="w-3 h-3 animate-spin" /> Running
          </Badge>
        );
      case "completed": 
        return (
          <Badge variant="outline" className="bg-emerald-500/10 text-emerald-600 border-emerald-500/20 flex items-center gap-1.5 w-fit">
            <CheckCircle2 className="w-3 h-3" /> Completed
          </Badge>
        );
      case "failed": 
        return (
          <Badge variant="outline" className="bg-destructive/10 text-destructive border-destructive/20 flex items-center gap-1.5 w-fit">
            <XCircle className="w-3 h-3" /> Failed
          </Badge>
        );
      default: 
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  return (
    <div className="p-6 lg:p-8 space-y-6 max-w-7xl mx-auto flex flex-col h-[calc(100vh-4rem)]">
      <div className="shrink-0">
        <h1 className="text-3xl font-bold tracking-tight text-foreground">Tool Sessions</h1>
        <p className="text-muted-foreground mt-1">History of tools executed by users.</p>
      </div>

      <Card className="flex-1 overflow-hidden border-border/50 shadow-sm flex flex-col">
        <div className="overflow-auto flex-1 relative bg-card">
          {isLoading ? (
            <div className="absolute inset-0 flex items-center justify-center bg-background/50">
              <Loader2 className="w-8 h-8 animate-spin text-primary" />
            </div>
          ) : (
            <Table>
              <TableHeader className="bg-muted/50 sticky top-0 z-10 backdrop-blur-sm">
                <TableRow>
                  <TableHead className="w-[120px] font-mono text-xs">ID</TableHead>
                  <TableHead>TOOL</TableHead>
                  <TableHead>USER</TableHead>
                  <TableHead>STATUS</TableHead>
                  <TableHead className="text-right">EXECUTED AT</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sessions?.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="h-64 text-center text-muted-foreground">
                      <div className="flex flex-col items-center justify-center h-full">
                        <Terminal className="w-8 h-8 text-muted-foreground/30 mb-3" />
                        <p>No tool sessions recorded yet.</p>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : (
                  sessions?.map((session) => (
                    <TableRow key={session.id} className="group transition-colors hover:bg-muted/30">
                      <TableCell className="font-mono text-xs text-muted-foreground">#{session.id}</TableCell>
                      <TableCell>
                        <div className="font-medium text-foreground flex items-center gap-2">
                          <Terminal className="w-4 h-4 text-muted-foreground" />
                          {session.toolName}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="text-sm">
                          {session.username ? `@${session.username}` : (
                            <span className="font-mono text-xs text-muted-foreground">{session.telegramId}</span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>{getStatusBadge(session.status)}</TableCell>
                      <TableCell className="text-right text-muted-foreground text-sm">
                        <div className="flex items-center justify-end gap-1.5">
                          <Clock className="w-3.5 h-3.5" />
                          {format(new Date(session.createdAt), "MMM d, HH:mm")}
                        </div>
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
  );
}
