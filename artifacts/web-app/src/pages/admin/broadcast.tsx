import { useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Send, Loader2, CheckCircle2, XCircle } from "lucide-react";

export default function Broadcast() {
  const { toast } = useToast();
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ sent: number; failed: number; total: number } | null>(null);

  const handleSend = async () => {
    if (!message.trim()) return;
    setSending(true);
    setResult(null);
    try {
      const res = await fetch("/api/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ message: message.trim() }),
      });
      if (!res.ok) throw new Error("Request failed");
      const data = await res.json();
      setResult(data);
      toast({ title: `Broadcast sent to ${data.sent} user${data.sent !== 1 ? "s" : ""}` });
      setMessage("");
    } catch {
      toast({ title: "Broadcast failed", variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  const remaining = 4000 - message.length;

  return (
    <div className="p-4 lg:p-8 max-w-2xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Broadcast</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Send a message to all approved users across all active bots.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Message</CardTitle>
          <CardDescription>
            Supports Telegram Markdown: *bold*, _italic_, `code`
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Textarea
            placeholder="Type your message here..."
            className="min-h-[160px] resize-none font-mono text-sm"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={4000}
            disabled={sending}
          />
          <div className="flex items-center justify-between">
            <span className={`text-xs ${remaining < 100 ? "text-destructive" : "text-muted-foreground"}`}>
              {remaining} characters remaining
            </span>
            <Button
              onClick={handleSend}
              disabled={!message.trim() || sending}
              className="gap-2"
            >
              {sending ? (
                <><Loader2 className="w-4 h-4 animate-spin" /> Sending...</>
              ) : (
                <><Send className="w-4 h-4" /> Send Broadcast</>
              )}
            </Button>
          </div>
        </CardContent>
      </Card>

      {result && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Result</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-3 gap-4 text-center">
              <div className="space-y-1">
                <p className="text-2xl font-bold">{result.total}</p>
                <p className="text-xs text-muted-foreground">Total users</p>
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-center gap-1">
                  <CheckCircle2 className="w-4 h-4 text-green-500" />
                  <p className="text-2xl font-bold text-green-600">{result.sent}</p>
                </div>
                <p className="text-xs text-muted-foreground">Delivered</p>
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-center gap-1">
                  {result.failed > 0 && <XCircle className="w-4 h-4 text-destructive" />}
                  <p className={`text-2xl font-bold ${result.failed > 0 ? "text-destructive" : "text-muted-foreground"}`}>
                    {result.failed}
                  </p>
                </div>
                <p className="text-xs text-muted-foreground">Failed</p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
