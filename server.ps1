#Requires -Version 7.0
<#
.SYNOPSIS
    เซิร์ฟเวอร์ในเครื่องสำหรับแอปบันทึกแคลอรี่ (ฟังเฉพาะ localhost)
.EXAMPLE
    .\server.ps1 -Mock          # ทดลองใช้โดยไม่ต้องมี API Key
.EXAMPLE
    .\server.ps1                # ใช้จริง: อ่าน OPENAI_API_KEY หรือถามแบบซ่อนตัวอักษร
#>
[CmdletBinding()]
param(
    [ValidateRange(1024, 65535)][int]$Port = 8787,
    [ValidatePattern('^[A-Za-z0-9._-]+$')][string]$Model = ($env:OPENAI_MODEL ? $env:OPENAI_MODEL : 'gpt-6-luna'),
    [switch]$Mock
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'server-lib.ps1')
$publicDir = Join-Path $PSScriptRoot 'public'

# เก็บ Key เป็น SecureString ในหน่วยความจำเท่านั้น ไม่เขียนลงไฟล์หรือ log
$token = $null
if (-not $Mock) {
    if ($env:OPENAI_API_KEY) {
        $token = ConvertTo-SecureString $env:OPENAI_API_KEY.Trim() -AsPlainText -Force
    }
    else {
        $token = Read-Host -Prompt 'วาง OpenAI API Key (ตัวอักษรจะถูกซ่อน)' -AsSecureString
    }
    if ($token.Length -eq 0) { throw 'ไม่ได้ระบุ API Key (หรือใช้ -Mock เพื่อทดลอง)' }
}

function Send-Bytes {
    param($Response, [int]$Status, [string]$ContentType, [byte[]]$Bytes)
    $Response.StatusCode = $Status
    $Response.ContentType = $ContentType
    $Response.Headers['Cache-Control'] = 'no-store'
    $Response.Headers['X-Content-Type-Options'] = 'nosniff'
    $Response.Headers['Referrer-Policy'] = 'no-referrer'
    $Response.Headers['Content-Security-Policy'] = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    $Response.ContentLength64 = $Bytes.Length
    $Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
    $Response.Close()
}

function Send-Json {
    param($Response, [int]$Status, $Data)
    $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Data -Depth 10 -Compress))
    Send-Bytes $Response $Status 'application/json; charset=utf-8' $bytes
}

function Read-LimitedBody {
    param($Request)
    if ($Request.ContentLength64 -gt $script:MaxBodyBytes) { throw (New-AppError 413 'ข้อมูลใหญ่เกินไป') }
    $buffer = [byte[]]::new(81920)
    $memory = [IO.MemoryStream]::new()
    while (($read = $Request.InputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
        if ($memory.Length + $read -gt $script:MaxBodyBytes) { throw (New-AppError 413 'ข้อมูลใหญ่เกินไป') }
        $memory.Write($buffer, 0, $read)
    }
    return [Text.Encoding]::UTF8.GetString($memory.ToArray())
}

function Invoke-FoodAnalysis {
    param([string]$ImageDataUrl)
    if ($Mock) { return Get-MockResult }

    $json = New-OpenAIRequestBody -ImageDataUrl $ImageDataUrl -Model $Model | ConvertTo-Json -Depth 20 -Compress
    try {
        $result = Invoke-RestMethod -Uri 'https://api.openai.com/v1/responses' -Method Post `
            -Authentication Bearer -Token $token `
            -ContentType 'application/json; charset=utf-8' `
            -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 60
    }
    catch [Microsoft.PowerShell.Commands.HttpResponseException] {
        $status = [int]$_.Exception.Response.StatusCode
        $code = ''
        try { $code = [string](ConvertFrom-Json $_.ErrorDetails.Message).error.code } catch {}
        # log เฉพาะ status/code ไม่ log ข้อความเต็มซึ่งอาจมีบางส่วนของ Key
        Write-Warning "OpenAI HTTP $status $code"
        throw (Get-UpstreamError -Status $status -Code $code)
    }
    catch {
        Write-Warning "เรียก OpenAI ไม่สำเร็จ: $($_.Exception.GetType().Name)"
        throw (New-AppError 504 'ติดต่อ OpenAI ไม่ได้หรือใช้เวลานานเกินไป')
    }
    return ConvertFrom-OpenAIResponse $result
}

function Invoke-Route {
    param($Context)
    $req = $Context.Request
    $res = $Context.Response
    $path = $req.Url.AbsolutePath

    # ปฏิเสธเครื่องอื่นในเครือข่าย แม้จะปลอม Host header เป็น localhost
    if (-not [Net.IPAddress]::IsLoopback($req.RemoteEndPoint.Address) -or
        -not (Test-RequestAllowed -Method $req.HttpMethod -HostHeader $req.Headers['Host'] `
                -Origin $req.Headers['Origin'] -ContentType $req.ContentType -Port $Port)) {
        Send-Json $res 403 @{ error = 'ไม่อนุญาต' }
        return
    }

    if ($req.HttpMethod -eq 'GET' -and $path -eq '/api/status') {
        Send-Json $res 200 @{ mock = [bool]$Mock; model = $Model }
        return
    }
    if ($req.HttpMethod -eq 'POST' -and $path -eq '/api/analyze') {
        $image = Get-ValidImageDataUrl (Read-LimitedBody $req)
        Send-Json $res 200 (Invoke-FoodAnalysis $image)
        return
    }
    $entry = Get-StaticEntry $path
    if ($req.HttpMethod -eq 'GET' -and $entry) {
        $file = Join-Path $publicDir $entry[0]
        Send-Bytes $res 200 $entry[1] ([IO.File]::ReadAllBytes($file))
        return
    }
    Send-Json $res 404 @{ error = 'ไม่พบหน้าที่ต้องการ' }
}

$listener = [Net.HttpListener]::new()
$listener.Prefixes.Add("http://localhost:$Port/")
try { $listener.Start() }
catch { throw "เปิดพอร์ต $Port ไม่ได้ (อาจมีโปรแกรมอื่นใช้อยู่ ลอง -Port เลขอื่น): $($_.Exception.Message)" }

Write-Host "เปิดแอปที่  http://localhost:$Port/"
Write-Host ($Mock ? 'โหมดจำลอง: ไม่เรียก OpenAI' : "โมเดล: $Model")
Write-Host 'กด Ctrl+C เพื่อปิด'

try {
    while ($listener.IsListening) {
        $task = $listener.GetContextAsync()
        while (-not $task.Wait(250)) {}   # รอเป็นช่วงสั้น ๆ เพื่อให้ Ctrl+C ทำงาน
        $context = $task.GetAwaiter().GetResult()
        try { Invoke-Route $context }
        catch {
            $status = $_.Exception.Data['Status']
            $message = $status ? $_.Exception.Message : 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์'
            if (-not $status) { Write-Warning "ข้อผิดพลาด: $($_.Exception.GetType().Name)"; $status = 500 }
            try { Send-Json $context.Response $status @{ error = $message } } catch {}
        }
    }
}
finally {
    $listener.Stop()
    $listener.Close()
}
