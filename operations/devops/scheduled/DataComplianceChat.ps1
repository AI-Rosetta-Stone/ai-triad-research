# t/2951: sending one chat message and knowing whether it was DELIVERED, for data-compliance-notify.ps1 and its watchdog.
# chat answers a send with { "ping": "p/N#M", "delivery": { "accepted": true } | { "failed": { "code": .. } } | null }: a ping ref alone is NOT delivery.
# A ping that was written but not delivered is kept and redelivered (no second ping); if chat will not redeliver it, a new one is sent, so a message can arrive
# twice but is never counted as delivered when it was not. The caller sets $ChatUri and $sender.

function Invoke-ChatCommand([string]$Command, $Payload) {
    $a = $Payload | ConvertTo-Json -Compress
    $rpc = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = 'app_run'; arguments = @{ app = 'chat'; command = $Command; args = @($a) } } } | ConvertTo-Json -Depth 6 -Compress
    $resp = Invoke-RestMethod -Uri $ChatUri -Method Post -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $rpc -TimeoutSec 60
    $stdout = [string]$resp.result.structuredContent.result.stdout
    if (-not $stdout.Trim().StartsWith('{')) { throw "chat $Command gave no JSON answer" }
    $stdout | ConvertFrom-Json
}

# Returns @{ Delivered = [bool]; Ping = 'p/N#M' or $null (nothing was written); Detail = why not }. Never throws.
function Send-DeliveredChat([string]$To, [string]$Body, [string]$PendingPing) {
    try {
        if ($PendingPing) {
            $r = Invoke-ChatCommand 'redeliver' @{ member = $sender; ping = $PendingPing }
            if ($r.PSObject.Properties['delivery'] -and $r.delivery -and $r.delivery.PSObject.Properties['accepted'] -and $r.delivery.accepted) { return @{ Delivered = $true; Ping = $PendingPing; Detail = 'redelivered' } }
            if (-not $r.PSObject.Properties['error']) { return @{ Delivered = $false; Ping = $PendingPing; Detail = "redelivery of $PendingPing was not accepted: $($r | ConvertTo-Json -Compress -Depth 5)" } }
            # Conflict or NotFound: chat will not redeliver this one (already claimed, or the outcome was never known), so send it anew.
        }
        $r = Invoke-ChatCommand 'send' @{ sender = $sender; to = $To; body = $Body }
        if (-not $r.PSObject.Properties['ping'] -or -not $r.ping) { return @{ Delivered = $false; Ping = $null; Detail = "chat refused the send: $($r | ConvertTo-Json -Compress -Depth 5)" } }
        $d = if ($r.PSObject.Properties['delivery']) { $r.delivery } else { $null }
        if ($d -and $d.PSObject.Properties['accepted'] -and $d.accepted) { return @{ Delivered = $true; Ping = [string]$r.ping; Detail = 'sent' } }
        # The human has no session to wake: chat answers delivery null, and the written ping is unread in their chat (t/3313).
        if ($To -ceq 'human' -and $null -eq $d) { return @{ Delivered = $true; Ping = [string]$r.ping; Detail = 'sent' } }
        return @{ Delivered = $false; Ping = [string]$r.ping; Detail = "$($r.ping) was written but not delivered: $(if ($d) { $d | ConvertTo-Json -Compress -Depth 5 } else { 'delivery unknown' })" }
    } catch { return @{ Delivered = $false; Ping = $PendingPing; Detail = $_.Exception.Message } }
}
