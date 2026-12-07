$k = [Environment]::GetEnvironmentVariable('GEMINI_API_KEY', 'User')
foreach ($m in 'gemini-3.5-flash-lite','gemini-3.1-pro-preview') {
    $body = @{ contents = @(@{ parts = @(@{ text = 'Reply with the single word ok.' }) }); generationConfig = @{ maxOutputTokens = 32; temperature = 0 } } | ConvertTo-Json -Depth 6
    try {
        $r = Invoke-RestMethod -Method Post -Uri "https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent" -Headers @{ 'x-goog-api-key' = $k } -ContentType 'application/json' -Body $body
        "$m -> modelVersion=$($r.modelVersion) in=$($r.usageMetadata.promptTokenCount) out=$($r.usageMetadata.candidatesTokenCount) thoughts=$($r.usageMetadata.thoughtsTokenCount)"
    } catch { "$m -> ERROR $($_.Exception.Message)" }
}
