#Requires -Version 7.0
# Unit test ของ server-lib.ps1 (ไม่ต้องติดตั้ง Pester, ไม่เรียกเครือข่าย)
. (Join-Path $PSScriptRoot '..' 'server-lib.ps1')

$script:passed = 0
$script:failed = 0

function Test-Case {
    param([string]$Name, [scriptblock]$Body)
    try { & $Body; $script:passed++; Write-Host "PASS $Name" }
    catch { $script:failed++; Write-Host "FAIL $Name : $($_.Exception.Message)" }
}
function Assert-Equal {
    param($Actual, $Expected)
    if ($Actual -cne $Expected) { throw "ได้ '$Actual' ต้องการ '$Expected'" }
}
function Assert-AppError {
    param([int]$Status, [scriptblock]$Body)
    try { & $Body | Out-Null }
    catch { Assert-Equal $_.Exception.Data['Status'] $Status; return }
    throw "ต้องเกิด error $Status แต่ผ่าน"
}
function ConvertTo-ImageBody {
    param([string]$Type, [byte[]]$Bytes)
    return @{ image = "data:image/$Type;base64,$([Convert]::ToBase64String($Bytes))" } | ConvertTo-Json -Compress
}
function New-FakeResponse {
    param([string]$Text, [string]$Status = 'completed', [string]$PartType = 'output_text')
    return [pscustomobject]@{
        status = $Status
        output = @(
            [pscustomobject]@{ type = 'reasoning' }
            [pscustomobject]@{ type = 'message'; content = @([pscustomobject]@{ type = $PartType; text = $Text }) }
        )
    }
}

$jpeg = [byte[]](0xFF, 0xD8, 0xFF, 0xE0, 0, 0)

Test-Case 'รับ JPEG ที่ถูกต้อง' {
    $url = Get-ValidImageDataUrl (ConvertTo-ImageBody 'jpeg' $jpeg)
    Assert-Equal $url.StartsWith('data:image/jpeg;base64,') $true
}
Test-Case 'ปฏิเสธ JSON เสีย' { Assert-AppError 400 { Get-ValidImageDataUrl '{oops' } }
Test-Case 'ปฏิเสธเมื่อไม่มี image' { Assert-AppError 400 { Get-ValidImageDataUrl '{"a":1}' } }
Test-Case 'ปฏิเสธ URL ภายนอก' { Assert-AppError 415 { Get-ValidImageDataUrl '{"image":"https://example.invalid/a.jpg"}' } }
Test-Case 'ปฏิเสธ base64 เสีย' { Assert-AppError 400 { Get-ValidImageDataUrl '{"image":"data:image/jpeg;base64,abc"}' } }
Test-Case 'ปฏิเสธเนื้อไฟล์ไม่ตรงชนิด' { Assert-AppError 415 { Get-ValidImageDataUrl (ConvertTo-ImageBody 'png' $jpeg) } }
Test-Case 'ปฏิเสธรูปเกินขนาด' {
    $big = [byte[]]::new($script:MaxImageBytes + 1)
    $big[0] = 0xFF; $big[1] = 0xD8; $big[2] = 0xFF
    Assert-AppError 413 { Get-ValidImageDataUrl (ConvertTo-ImageBody 'jpeg' $big) }
}

Test-Case 'ตรวจ Host / Origin / Content-Type' {
    $ok = @{ Method = 'POST'; HostHeader = 'localhost:8787'; Origin = 'http://localhost:8787'; ContentType = 'application/json'; Port = 8787 }
    Assert-Equal (Test-RequestAllowed @ok) $true
    foreach ($change in @{ HostHeader = 'evil.invalid:8787' }, @{ Origin = 'http://evil.invalid' }, @{ Origin = '' }, @{ ContentType = 'text/plain' }) {
        $bad = $ok.Clone()
        foreach ($key in $change.Keys) { $bad[$key] = $change[$key] }
        Assert-Equal (Test-RequestAllowed @bad) $false
    }
}

Test-Case 'เสิร์ฟเฉพาะไฟล์ในรายชื่อ' {
    Assert-Equal (Get-StaticEntry '/')[0] 'index.html'
    Assert-Equal (Get-StaticEntry '/../server.ps1') $null
    Assert-Equal (Get-StaticEntry '/server.ps1') $null
}

Test-Case 'request body ใช้ strict schema และ store=false' {
    $body = New-OpenAIRequestBody -ImageDataUrl 'data:image/jpeg;base64,AAAA' -Model 'm'
    $json = $body | ConvertTo-Json -Depth 20 | ConvertFrom-Json
    Assert-Equal $json.store $false
    Assert-Equal $json.text.format.strict $true
    Assert-Equal $json.input[0].content[1].type 'input_image'
    Assert-Equal $json.text.format.schema.properties.dishes.items.additionalProperties $false
}

Test-Case 'แปลงคำตอบ ปัดเศษ จำกัดช่วง และทิ้งรายการเสีย' {
    $text = '{"is_food":true,"note":"n","dishes":[{"name":"ข้าว","portion":"1","calories":200.6},{"name":"","portion":"","calories":5},{"name":"แกง","portion":"","calories":999999},{"name":"x","portion":"","calories":"abc"}]}'
    $r = ConvertFrom-OpenAIResponse (New-FakeResponse $text)
    Assert-Equal $r.dishes.Count 2
    Assert-Equal $r.dishes[0].calories 201
    Assert-Equal $r.dishes[1].calories 5000
    Assert-Equal $r.isFood $true
}
Test-Case 'จานเดียวยังเป็น array ใน JSON' {
    $r = ConvertFrom-OpenAIResponse (New-FakeResponse '{"is_food":true,"note":"","dishes":[{"name":"ก","portion":"","calories":1}]}')
    Assert-Equal ((ConvertTo-Json -InputObject $r -Depth 10 -Compress) -match '"dishes":\[') $true
}
Test-Case 'ไม่ใช่อาหาร' {
    $r = ConvertFrom-OpenAIResponse (New-FakeResponse '{"is_food":false,"note":"","dishes":[]}')
    Assert-Equal $r.isFood $false
}
Test-Case 'โมเดลปฏิเสธ' { Assert-AppError 422 { ConvertFrom-OpenAIResponse (New-FakeResponse '' 'completed' 'refusal') } }
Test-Case 'คำตอบไม่ครบ' { Assert-AppError 502 { ConvertFrom-OpenAIResponse (New-FakeResponse '{}' 'incomplete') } }
Test-Case 'คำตอบไม่ใช่ JSON' { Assert-AppError 502 { ConvertFrom-OpenAIResponse (New-FakeResponse 'hello') } }
Test-Case 'แปลง error จาก OpenAI' {
    Assert-Equal (Get-UpstreamError -Status 429 -Code '').Data['Status'] 429
    Assert-Equal (Get-UpstreamError -Status 401 -Code '').Data['Status'] 502
    Assert-Equal (Get-UpstreamError -Status 429 -Code 'insufficient_quota').Message.Contains('เครดิต') $true
}

Write-Host "`nผ่าน $script:passed / ไม่ผ่าน $script:failed"
if ($script:failed) { exit 1 }
