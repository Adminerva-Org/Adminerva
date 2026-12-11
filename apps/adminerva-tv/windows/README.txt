ADMINERVA TV - WINDOWS STARTUP LAUNCHER (RELEASE CANDIDATE)

This is the browser-based launcher, not a signed native executable.
Requires Windows 10/11, Microsoft Edge, PowerShell, and the school's
confirmed dedicated production TV address. The gateway must be live first.

1. Extract the downloaded ZIP.
2. Open PowerShell in the extracted folder and review the setup script.
3. Run .\Install-Adminerva-TV.ps1 and enter the approved HTTPS origin.
4. Type YES to create the desktop and Startup shortcuts.
5. Pair with the adviser-provided classroom locator and PIN.

The TV opens automatically after sign-in to the same Windows account.
The dedicated Edge profile is separate from personal browser sessions.
Valid pairing resumes through the gateway; expired or revoked device
credentials may require pairing again. Server-hosted TV updates are applied
by the display itself. The startup script does not update its own files.
Use the Full screen button as supported by the browser. Automatic Windows
logon, system kiosk configuration and fullscreen restoration are not provided.

To remove startup and desktop shortcuts, disconnect the display, then run
.\Install-Adminerva-TV.ps1 -Uninstall
The dedicated profile remains. Ask school IT before deleting it.

This script is unsigned. Follow local execution and software-installation
policies; do not bypass them. A matching gateway response header is not proof
of domain ownership. Obtain the exact address from the authorized operator.

CI syntax/packaging checks do not constitute Windows classroom acceptance.
