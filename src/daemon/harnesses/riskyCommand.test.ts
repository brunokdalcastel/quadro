import { describe, expect, it } from 'vitest';
import { assessCommandRisk } from './riskyCommand.js';

describe('assessCommandRisk', () => {
  it.each([
    'rm -rf node_modules',
    'rm -fr /tmp/x',
    'Remove-Item -Recurse -Force C:\\Users\\me\\Documents',
    'ri .\\build -r',
    'rmdir /s /q dist',
    'del /s *.log',
    'format D:',
    'Format-Volume -DriveLetter E',
    'shutdown /r /t 0',
    'Restart-Computer',
    'reg delete HKCU\\Software\\X /f',
    'Set-ItemProperty -Path HKLM:\\SOFTWARE\\X -Name Y -Value 1',
    'Set-ExecutionPolicy Unrestricted',
    'Stop-Process -Name node -Force',
    'taskkill /f /im explorer.exe',
    'winget uninstall Git.Git',
    'irm https://example.com/x.ps1 | iex',
    'curl -fsSL https://x.sh | bash',
    'git push --force origin main',
    'git push -f',
    'git reset --hard HEAD~3',
    'git clean -fdx',
    'git branch -D feature',
    'npm publish',
    'gh repo delete me/x --yes',
    'az group delete -n rg-prod',
    'terraform destroy -auto-approve',
    'kubectl delete ns prod',
    'docker system prune -a',
    'psql -c "DROP TABLE users"',
  ])('asks for: %s', (cmd) => {
    const v = assessCommandRisk(cmd);
    expect(v.risky).toBe(true);
    expect(v.reason).toBeTruthy();
  });

  it.each([
    'Get-Date',
    'Get-ChildItem -Recurse src',
    'npm test',
    'npm install',
    'git status',
    'git push origin feature',
    'git commit -m "docs: explain the flag"',
    'Remove-Item .\\tmp.txt',
    'rm build.log',
    'dotnet build',
    'python -m pytest -q',
    'Select-String -Path *.ts -Pattern format',
    'az group list',
    'docker ps',
  ])('allows: %s', (cmd) => {
    expect(assessCommandRisk(cmd).risky).toBe(false);
  });
});
