param(
    [switch]$Forzar
)

$ErrorActionPreference = "Stop"

$repoRoot = $PSScriptRoot
$cobaltDir = Join-Path $repoRoot "cobalt"
$cobaltRepo = "https://github.com/zImPatrick/cobalt.git"
$branch = "meowing.de"

Write-Host "==> Verificando repositorio de Cobalt ($branch)..." -ForegroundColor Cyan

$needsBuild = $Forzar.IsPresent

if (-not (Test-Path $cobaltDir)) {
    Write-Host "No existe la carpeta 'cobalt'. Clonando..." -ForegroundColor Yellow
    git clone --depth 1 --branch $branch $cobaltRepo $cobaltDir
    if ($LASTEXITCODE -ne 0) { throw "Error al clonar Cobalt." }
    $needsBuild = $true
} else {
    $before = (git -C $cobaltDir rev-parse --short HEAD).Trim()
    Write-Host "Commit actual: $before"

    $dirty = (git -C $cobaltDir status --porcelain)
    $stashed = $false
    if ($dirty) {
        Write-Host "Guardando parches locales temporalmente (git stash)..." -ForegroundColor Yellow
        git -C $cobaltDir stash push -m "robinhood-local-patch" | Out-Null
        if ($LASTEXITCODE -eq 0) { $stashed = $true }
    }

    git -C $cobaltDir pull origin $branch
    if ($LASTEXITCODE -ne 0) {
        if ($stashed) { git -C $cobaltDir stash pop | Out-Null }
        throw "Error al ejecutar git pull en cobalt/."
    }

    if ($stashed) {
        $internalPath = Join-Path $cobaltDir "api\src\stream\internal.js"
        if (Select-String -Path $internalPath -Pattern "Range: 'bytes=0-0'" -Quiet) {
            Write-Host "El parche de Range GET ya fue incluido oficialmente; descartando stash local." -ForegroundColor Green
            git -C $cobaltDir stash drop | Out-Null
        } else {
            Write-Host "Reaplicando parche local de Range GET..." -ForegroundColor Yellow
            git -C $cobaltDir stash pop | Out-Null
            if ($LASTEXITCODE -ne 0) {
                Write-Warning "Hubo conflicto al reaplicar el parche local. Revisa 'git -C cobalt status'."
            }
        }
    }

    $after = (git -C $cobaltDir rev-parse --short HEAD).Trim()
    if ($before -ne $after) {
        Write-Host "Actualizado: $before -> $after" -ForegroundColor Green
        $needsBuild = $true
    } else {
        Write-Host "Cobalt ya está en el último commit ($after)." -ForegroundColor Green
    }
}

if (-not $needsBuild) {
    Write-Host "No hay cambios nuevos. Usa '.\actualizar-cobalt.ps1 -Forzar' si quieres reconstruir Docker de todos modos." -ForegroundColor Gray
} else {
    Write-Host "`n==> Reconstruyendo y reiniciando contenedor Docker..." -ForegroundColor Cyan
    Push-Location -LiteralPath $repoRoot
    try {
        docker compose up -d --build
        if ($LASTEXITCODE -ne 0) { throw "Error al reconstruir el contenedor de Docker." }

        Write-Host "`n==> Limpiando imágenes antiguas sin uso..." -ForegroundColor Cyan
        docker image prune -f | Out-Null
    } finally {
        Pop-Location
    }
}

Write-Host "`n==> Verificando estado de Cobalt API (http://127.0.0.1:9000/)..." -ForegroundColor Cyan
$ok = $false
for ($i = 0; $i -lt 10; $i++) {
    try {
        $info = Invoke-RestMethod -Uri "http://127.0.0.1:9000/" -TimeoutSec 5
        $commitShort = ($info.git.commit).Substring(0, [Math]::Min(7, $info.git.commit.Length))
        Write-Host "[OK] Cobalt v$($info.cobalt.version) activo | rama: $($info.git.branch) | commit: $commitShort | servicios: $($info.cobalt.services.Count)" -ForegroundColor Green
        $ok = $true
        break
    } catch {
        Start-Sleep -Seconds 1
    }
}

if (-not $ok) {
    Write-Warning "No se recibió respuesta de http://127.0.0.1:9000/. Revisa con: docker logs robinhood-cobalt-1"
    exit 1
}
