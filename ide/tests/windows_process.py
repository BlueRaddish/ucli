"""Native CreateProcess for an inactive desktop; subprocess.STARTUPINFO omits lpDesktop."""
import ctypes
from ctypes import wintypes
import msvcrt
import os
import subprocess


class Startup(ctypes.Structure):
    _fields_=[('cb',wintypes.DWORD),('lpReserved',wintypes.LPWSTR),('lpDesktop',wintypes.LPWSTR),
        ('lpTitle',wintypes.LPWSTR),('dwX',wintypes.DWORD),('dwY',wintypes.DWORD),
        ('dwXSize',wintypes.DWORD),('dwYSize',wintypes.DWORD),('dwXCountChars',wintypes.DWORD),
        ('dwYCountChars',wintypes.DWORD),('dwFillAttribute',wintypes.DWORD),('dwFlags',wintypes.DWORD),
        ('wShowWindow',wintypes.WORD),('cbReserved2',wintypes.WORD),('lpReserved2',ctypes.c_void_p),
        ('hStdInput',wintypes.HANDLE),('hStdOutput',wintypes.HANDLE),('hStdError',wintypes.HANDLE)]


class ProcessInfo(ctypes.Structure):
    _fields_=[('hProcess',wintypes.HANDLE),('hThread',wintypes.HANDLE),('dwProcessId',wintypes.DWORD),('dwThreadId',wintypes.DWORD)]


kernel32=ctypes.WinDLL('kernel32',use_last_error=True)
kernel32.CreateProcessW.argtypes=[wintypes.LPCWSTR,wintypes.LPWSTR,ctypes.c_void_p,ctypes.c_void_p,wintypes.BOOL,
    wintypes.DWORD,ctypes.c_void_p,wintypes.LPCWSTR,ctypes.POINTER(Startup),ctypes.POINTER(ProcessInfo)]
kernel32.CreateProcessW.restype=wintypes.BOOL
kernel32.GetExitCodeProcess.argtypes=[wintypes.HANDLE,ctypes.POINTER(wintypes.DWORD)]
kernel32.WaitForSingleObject.argtypes=[wintypes.HANDLE,wintypes.DWORD]
kernel32.CloseHandle.argtypes=[wintypes.HANDLE]


class DesktopProcess:
    def __init__(self,command,desktop,cwd,environment,log):
        self.command=command
        self.returncode=None
        startup=Startup()
        startup.cb=ctypes.sizeof(startup)
        startup.lpDesktop=desktop
        startup.dwFlags=0x100
        os.set_inheritable(log.fileno(),True)
        with open(os.devnull,'rb') as empty:
            os.set_inheritable(empty.fileno(),True)
            startup.hStdInput=msvcrt.get_osfhandle(empty.fileno())
            startup.hStdOutput=startup.hStdError=msvcrt.get_osfhandle(log.fileno())
            info=ProcessInfo()
            env=ctypes.create_unicode_buffer('\0'.join(f'{key}={value}' for key,value in sorted(environment.items(),key=lambda pair:pair[0].upper()))+'\0\0')
            line=ctypes.create_unicode_buffer(subprocess.list2cmdline(command))
            if not kernel32.CreateProcessW(command[0],line,None,None,True,0x08000400,env,str(cwd),ctypes.byref(startup),ctypes.byref(info)):
                raise ctypes.WinError(ctypes.get_last_error())
        self.handle=info.hProcess
        self.pid=info.dwProcessId
        kernel32.CloseHandle(info.hThread)

    def poll(self):
        value=wintypes.DWORD()
        if not kernel32.GetExitCodeProcess(self.handle,ctypes.byref(value)):
            raise ctypes.WinError(ctypes.get_last_error())
        if value.value!=259:
            self.returncode=value.value
        return self.returncode

    def wait(self,timeout=None):
        result=kernel32.WaitForSingleObject(self.handle,0xffffffff if timeout is None else int(timeout*1000))
        if result==258:
            raise subprocess.TimeoutExpired(self.command,timeout)
        if result!=0:
            raise ctypes.WinError(ctypes.get_last_error())
        return self.poll()

    def close(self):
        if self.handle:
            kernel32.CloseHandle(self.handle)
            self.handle=None
