$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$localEnv = Join-Path $projectRoot '.env.local'
$publicConfig = Join-Path $projectRoot 'public\supabase-config.js'

if (!(Test-Path $localEnv) -or !(Test-Path $publicConfig)) {
  throw 'Project configuration files are missing.'
}

$envText = Get-Content $localEnv -Raw
$urlMatch = [regex]::Match($envText, '(?m)^SUPABASE_URL=(.+)$')
$bootstrapMatch = [regex]::Match($envText, '(?m)^IAM_BOOTSTRAP_SECRET=(.+)$')
$configText = Get-Content $publicConfig -Raw
$keyMatch = [regex]::Match($configText, 'publishableKey:\s*"([^"]+)"')

if (!$urlMatch.Success -or !$bootstrapMatch.Success -or !$keyMatch.Success) {
  throw 'Supabase URL, publishable key, or bootstrap secret is missing.'
}

$secureCode = Read-Host 'أدخل كود التسجيل الحالي (لن يظهر أثناء الكتابة)' -AsSecureString
$codePointer = [IntPtr]::Zero

try {
  $codePointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureCode)
  $plainCode = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($codePointer)
  $body = @{ action = 'set-signup-code'; signup_code = $plainCode } | ConvertTo-Json -Compress
  $headers = @{
    apikey = $keyMatch.Groups[1].Value
    'x-bootstrap-secret' = $bootstrapMatch.Groups[1].Value
  }

  Invoke-RestMethod `
    -Method Post `
    -Uri "$($urlMatch.Groups[1].Value)/functions/v1/auth-admin" `
    -Headers $headers `
    -ContentType 'application/json' `
    -Body $body | Out-Null

  Write-Output 'تم حفظ الكود للتحقق ونسخة مشفرة للعرض الإداري.'
}
finally {
  if ($codePointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($codePointer)
  }
  $plainCode = $null
  $body = $null
  $headers = $null
  $secureCode.Dispose()
}
