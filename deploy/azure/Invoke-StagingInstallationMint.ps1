<#
.SYNOPSIS
One-off, STAGING-ONLY probe (t/2281, Security p/249#308): what can the staging data GitHub App installation
grant? Mints ONE installation token asking for contents:write + pull_requests:write on ONE repository and
prints only the HTTP status, the permission keys and levels GitHub returned, and the repository count.

.DESCRIPTION
Run ONCE by the person who already holds the Key Vault access (the PI, or whoever the PI names), after Security
has read this file in full. It is not a CI step and the DeployAzure role does not run it.

Handling of the secret (the whole point of the script):
  * The private key is read from the staging Key Vault secret INSIDE this process (az keyvault secret show,
    stdout captured into a variable). It is never echoed, written to disk, put in argv, or put in an
    environment variable of a child process. The JWT is signed in memory (RS256 via .NET RSA).
  * The installation token that GitHub returns is read into a variable only to be dropped: it is never
    printed, logged or stored. The script does not use it for anything.
  * Output is ONLY: HTTP status, permission keys with levels, repository count. Not the installation id, not
    the app id, not the repository name, not the vault or secret name.
  * ONE POST, no retries. Any error prints a fixed sentence and the HTTP status code only (the error body is
    not printed: it can name the repository or installation).

Refusal guards (each stops the script before the key is read): the target app is `taxonomy-editor-staging`;
the staging installation id and App id are read from THAT app's own environment and must differ from the prod
app's; the key secret name and the vault must be the staging ones; the repository must be a `-staging` data
repository. The staging values are never typed into this script or passed on its command line.

Requires: Azure CLI signed in as someone who may read the staging vault secret, and PowerShell 7.
Run in a normal terminal: no Start-Transcript, no -Debug (it prints nothing secret, but a transcript would
still capture the guard text). Run from a normal repo path (not C:\tmp):
  pwsh -NoProfile -File deploy/azure/Invoke-StagingInstallationMint.ps1
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ResourceGroup = 'ai-triad'
$StagingApp = 'taxonomy-editor-staging'
$ProdApp = 'taxonomy-editor'
$StagingVaultHostPrefix = 'kv-ait-stg-'

function Stop-Probe([string]$Why) {
    Write-Host "REFUSED: $Why"
    exit 2
}

function Get-AppEnv([string]$App) {
    $raw = az containerapp show -n $App -g $ResourceGroup --query 'properties.template.containers[0].env' -o json --only-show-errors
    if ($LASTEXITCODE -ne 0) { Stop-Probe "could not read the environment of the $App app (az exit $LASTEXITCODE)" }
    $map = @{}
    foreach ($e in ($raw | ConvertFrom-Json)) {
        $secretRef = if ($e.PSObject.Properties.Name -contains 'secretRef') { $e.secretRef } else { $null }
        $value = if ($e.PSObject.Properties.Name -contains 'value') { $e.value } else { $null }
        $map[$e.name] = @{ value = $value; secretRef = $secretRef }
    }
    return $map
}

function Get-EnvValue($Env, [string]$Name) {
    if (-not $Env.ContainsKey($Name) -or [string]::IsNullOrWhiteSpace($Env[$Name].value)) { return $null }
    return [string]$Env[$Name].value
}

# ── Guards: everything is read from the apps' own configuration, nothing is typed in ─────────────────────
$stg = Get-AppEnv $StagingApp
$prod = Get-AppEnv $ProdApp

$appId = Get-EnvValue $stg 'GITHUB_APP_ID'
$installationId = Get-EnvValue $stg 'GITHUB_APP_INSTALLATION_ID'
$secretName = Get-EnvValue $stg 'GITHUB_APP_PRIVATE_KEY_SECRET_NAME'
$repoSetting = Get-EnvValue $stg 'GITHUB_REPO'
if (-not $appId -or -not $installationId -or -not $secretName -or -not $repoSetting) {
    Stop-Probe 'the staging app is missing one of GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY_SECRET_NAME, GITHUB_REPO'
}

# 'Differs from prod' is checked only when the prod value is readable. A prod value held as a secret reference
# cannot be read here: say so (no silent pass) and rely on the other staging guards below (they are all read
# from the staging app). Do not refuse in that case, or the script could never run.
$prodInstallationId = Get-EnvValue $prod 'GITHUB_APP_INSTALLATION_ID'
if ($null -eq $prodInstallationId) { Write-Host "WARNING: the prod value is a secret reference, so 'differs from prod' could not be checked (installation id)" }
elseif ($installationId -eq $prodInstallationId) { Stop-Probe 'the staging installation id equals the prod one' }
$prodAppId = Get-EnvValue $prod 'GITHUB_APP_ID'
if ($null -eq $prodAppId) { Write-Host "WARNING: the prod value is a secret reference, so 'differs from prod' could not be checked (App id)" }
elseif ($appId -eq $prodAppId) { Stop-Probe 'the staging App id equals the prod one (the t/4587 staging App is not configured)' }
if ($secretName -notmatch '-staging$') { Stop-Probe 'the key secret name is not a staging secret name' }

$repoName = ($repoSetting -split '/')[-1]
if ($repoName -notmatch '-staging$') { Stop-Probe 'the repository is not a -staging data repository' }
if ($installationId -notmatch '^\d+$' -or $appId -notmatch '^\d+$') { Stop-Probe 'an App or installation id is not numeric' }

# The vault: the staging one only. The URL comes from the staging template parameter default, so derive it
# from the vault list instead of trusting a typed name: it must start with the staging prefix.
$vaultName = az keyvault list -g $ResourceGroup --query "[?starts_with(name, '$StagingVaultHostPrefix')].name | [0]" -o tsv --only-show-errors
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($vaultName)) { Stop-Probe 'could not find the staging Key Vault' }

# ── Read the key (inside this process only), sign the JWT in memory ──────────────────────────────────────
# -o tsv returns a multi-line PEM as string[]: join it back into one string before ImportFromPem.
$pem = (az keyvault secret show --vault-name $vaultName --name $secretName --query value -o tsv --only-show-errors) -join "`n"
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($pem)) { Stop-Probe 'the staging key secret could not be read by this sign-in' }

function ConvertTo-Base64Url([byte[]]$Bytes) {
    return [Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

$jwt = $null
$rsa = [System.Security.Cryptography.RSA]::Create()
try {
    $rsa.ImportFromPem($pem)
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $header = ConvertTo-Base64Url ([Text.Encoding]::UTF8.GetBytes('{"alg":"RS256","typ":"JWT"}'))
    $payload = ConvertTo-Base64Url ([Text.Encoding]::UTF8.GetBytes((@{ iat = $now - 60; exp = $now + 540; iss = $appId } | ConvertTo-Json -Compress)))
    $sig = $rsa.SignData([Text.Encoding]::UTF8.GetBytes("$header.$payload"), [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $jwt = "$header.$payload." + (ConvertTo-Base64Url $sig)
}
finally {
    $rsa.Dispose()
    $pem = $null
}

# ── ONE request, no retries ─────────────────────────────────────────────────────────────────────────────
$body = @{
    permissions  = @{ contents = 'write'; pull_requests = 'write' }
    repositories = @($repoName)
} | ConvertTo-Json -Compress -Depth 4

$status = $null
$answer = $null
try {
    $resp = Invoke-WebRequest -Method Post -Uri "https://api.github.com/app/installations/$installationId/access_tokens" `
        -Headers @{ Authorization = "Bearer $jwt"; Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28'; 'User-Agent' = 'aitriad-staging-mint-probe' } `
        -ContentType 'application/json' -Body $body -SkipHttpErrorCheck
    $status = [int]$resp.StatusCode
    if ($status -ge 200 -and $status -lt 300) { $answer = $resp.Content | ConvertFrom-Json }
}
catch {
    Write-Host 'REQUEST FAILED before an HTTP status (network or TLS); nothing was minted.'
    $jwt = $null
    exit 1
}
finally {
    $jwt = $null
}

Write-Host "HTTP status: $status"
if ($null -eq $answer) {
    Write-Host 'No token was granted. The response body is not printed (it can name the repository or installation).'
    exit 1
}

Write-Host 'permissions returned:'
foreach ($p in $answer.permissions.PSObject.Properties | Sort-Object Name) { Write-Host ("  {0} = {1}" -f $p.Name, $p.Value) }
$repoCount = if ($answer.PSObject.Properties.Name -contains 'repositories' -and $answer.repositories) { @($answer.repositories).Count } else { 0 }
Write-Host "repositories listed: $repoCount"
$asked = @{ contents = 'write'; pull_requests = 'write' }
foreach ($k in $asked.Keys) {
    $got = $answer.permissions.$k
    Write-Host ("asked {0}={1}: {2}" -f $k, $asked[$k], $(if ($got -eq $asked[$k]) { 'granted as asked' } elseif ($got) { "granted WEAKER ($got)" } else { 'MISSING' }))
}

# The token is dropped here, unused and never printed.
$answer = $null
$resp = $null
