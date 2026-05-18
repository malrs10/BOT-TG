import { useState } from "react";
import { 
  useListBots, 
  useCreateBot, 
  useDeleteBot, 
  useToggleBot,
  getListBotsQueryKey,
  getGetDashboardStatsQueryKey
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Bot, Plus, Trash2, Loader2, Users } from "lucide-react";
import { format } from "date-fns";

const addBotSchema = z.object({
  token: z.string().min(10, "Valid Telegram Bot Token is required"),
  name: z.string().optional(),
});

type AddBotValues = z.infer<typeof addBotSchema>;

export default function Bots() {
  const { data: bots, isLoading } = useListBots();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [isAddOpen, setIsAddOpen] = useState(false);

  const createMutation = useCreateBot();
  const deleteMutation = useDeleteBot();
  const toggleMutation = useToggleBot();

  const form = useForm<AddBotValues>({
    resolver: zodResolver(addBotSchema),
    defaultValues: { token: "", name: "" },
  });

  const invalidateQueries = () => {
    queryClient.invalidateQueries({ queryKey: getListBotsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetDashboardStatsQueryKey() });
  };

  const onAddSubmit = (data: AddBotValues) => {
    createMutation.mutate({ data }, {
      onSuccess: () => {
        toast({ title: "Bot added successfully" });
        setIsAddOpen(false);
        form.reset();
        invalidateQueries();
      },
      onError: (error: any) => {
        toast({ 
          title: "Failed to add bot", 
          description: error.message || "Invalid token or network error",
          variant: "destructive"
        });
      }
    });
  };

  const handleToggle = (id: number, currentActive: boolean) => {
    toggleMutation.mutate({ id }, {
      onSuccess: () => {
        toast({ title: `Bot ${currentActive ? "deactivated" : "activated"}` });
        invalidateQueries();
      }
    });
  };

  const handleDelete = (id: number) => {
    if (!window.confirm("Are you sure you want to delete this bot? This action cannot be undone.")) return;
    deleteMutation.mutate({ id }, {
      onSuccess: () => {
        toast({ title: "Bot deleted" });
        invalidateQueries();
      }
    });
  };

  return (
    <div className="p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-foreground">Bots</h1>
          <p className="text-muted-foreground mt-1">Manage your connected Telegram bots.</p>
        </div>

        <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
          <DialogTrigger asChild>
            <Button className="shrink-0 font-medium">
              <Plus className="w-4 h-4 mr-2" /> Add Bot
            </Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-[425px]">
            <DialogHeader>
              <DialogTitle>Add New Telegram Bot</DialogTitle>
            </DialogHeader>
            <form onSubmit={form.handleSubmit(onAddSubmit)} className="space-y-4 pt-4">
              <div className="space-y-2">
                <Label htmlFor="token">Bot Token</Label>
                <Input
                  id="token"
                  placeholder="1234567890:ABCdefGhIJKlmNoPQRsTUVwxyZ"
                  {...form.register("token")}
                  className="font-mono text-sm"
                />
                {form.formState.errors.token && (
                  <p className="text-xs text-destructive">{form.formState.errors.token.message}</p>
                )}
                <p className="text-xs text-muted-foreground">Obtain this from @BotFather on Telegram.</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="name">Display Name (Optional)</Label>
                <Input
                  id="name"
                  placeholder="My Spam Bot"
                  {...form.register("name")}
                />
              </div>
              <DialogFooter className="pt-4">
                <Button type="submit" disabled={createMutation.isPending} className="w-full sm:w-auto">
                  {createMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                  Connect Bot
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {[1,2,3].map(i => (
            <Card key={i} className="h-48 border-border/50 shadow-sm animate-pulse bg-muted/20" />
          ))}
        </div>
      ) : bots?.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-64 border-2 border-dashed border-border rounded-xl bg-muted/10 text-center px-4">
          <Bot className="w-12 h-12 text-muted-foreground/50 mb-4" />
          <h3 className="text-lg font-medium text-foreground">No bots connected</h3>
          <p className="text-sm text-muted-foreground mt-1 max-w-sm">
            You haven't connected any Telegram bots yet. Add your first bot token to start managing users.
          </p>
          <Button variant="outline" className="mt-6" onClick={() => setIsAddOpen(true)}>
            <Plus className="w-4 h-4 mr-2" /> Add your first bot
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
          {bots?.map((bot) => (
            <Card key={bot.id} className={`border-border/50 shadow-sm relative overflow-hidden transition-all duration-200 ${!bot.active ? 'opacity-75 grayscale-[0.2]' : ''}`}>
              <div className={`absolute top-0 left-0 w-1 h-full ${bot.active ? 'bg-emerald-500' : 'bg-muted'}`} />
              <CardHeader className="pb-3 flex flex-row items-start justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Bot className="w-5 h-5 text-primary" />
                    {bot.name || "Unnamed Bot"}
                  </CardTitle>
                  <CardDescription className="font-mono text-xs mt-2 truncate w-48 bg-muted/50 p-1 px-2 rounded inline-block" title={bot.token}>
                    {bot.token.substring(0, 8)}...{bot.token.substring(bot.token.length - 4)}
                  </CardDescription>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <Badge variant={bot.active ? "default" : "secondary"} className={bot.active ? "bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20" : ""}>
                    {bot.active ? "Active" : "Inactive"}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between mt-2 pt-4 border-t border-border/50">
                  <div className="flex items-center gap-4 text-sm text-muted-foreground">
                    <div className="flex items-center gap-1.5" title="Total users">
                      <Users className="w-4 h-4" />
                      <span className="font-mono font-medium">{bot.userCount || 0}</span>
                    </div>
                    <div className="text-xs">
                      Added {format(new Date(bot.createdAt), "MMM d")}
                    </div>
                  </div>
                  
                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-2">
                      <Switch 
                        checked={bot.active} 
                        onCheckedChange={() => handleToggle(bot.id, bot.active)}
                        disabled={toggleMutation.isPending}
                      />
                    </div>
                    <Button 
                      variant="ghost" 
                      size="icon" 
                      className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10 -mr-2"
                      onClick={() => handleDelete(bot.id)}
                      disabled={deleteMutation.isPending}
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
