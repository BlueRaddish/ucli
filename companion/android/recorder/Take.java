package dev.blueraddish.ucli.companion;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

// One bounded in-memory take. No file exists until an explicit export.
final class Take {
    static final int RATE = 16000, MAX_SECONDS = 300, MAX_SAMPLES = RATE * MAX_SECONDS;
    private final byte[] wave = new byte[44 + MAX_SAMPLES * 2];
    private volatile int samples;
    private boolean sealed, erased;

    static String interruption(boolean appVisible, boolean lockAllowed, boolean locked,
                               boolean notice, boolean permission, boolean sameInput,
                               boolean muted, long elapsedMillis, long idleMillis) {
        if (!notice) return "Recording notification unavailable";
        if (!permission) return "Microphone permission lost";
        if (locked && !lockAllowed) return "Screen locked";
        if (!appVisible && !(lockAllowed && locked)) return "Recorder left the foreground";
        if (!sameInput) return "Input changed or disconnected";
        if (muted) return "Input muted or interrupted";
        if (elapsedMillis >= MAX_SECONDS * 1000L) return "Five-minute limit reached";
        if (idleMillis >= 3000L) return "Input stopped responding";
        return null;
    }

    // Keyguard can disappear just before Activity.onStart. While that window
    // is unresolved do not read audio. Discard the queue before retaining
    // any more samples, even if Android immediately locks the device again.
    static final class Wake {
        private boolean wasLocked, flushing;
        private long deadline = -1;
        enum Action { ACCEPT, HOLD, DRAIN, END }

        Action next(boolean visible, boolean allowed, boolean locked, long now) {
            if (deadline>=0 && now>=deadline) return Action.END;
            if (!visible && !locked) {
                if (!allowed || !wasLocked) return Action.END;
                if (deadline<0) deadline=now+600;
                flushing=true;
                return Action.HOLD;
            }
            if (locked && !allowed) return Action.END;
            if (wasLocked && !locked) flushing=true;
            wasLocked=locked;
            deadline=-1;
            return flushing ? Action.DRAIN : Action.ACCEPT;
        }

        void drained() { flushing=false; }
    }

    int count() { return samples; }
    synchronized boolean append(short[] pcm, int count) {
        if (sealed || erased) throw new IllegalStateException("Take closed");
        if (count < 0 || count > pcm.length) throw new IllegalArgumentException("Sample count");
        int end = Math.min(count, MAX_SAMPLES - samples);
        int offset = 44 + 2 * samples;
        for (int i = 0; i < end; i++) {
            wave[offset++] = (byte)pcm[i];
            wave[offset++] = (byte)(pcm[i] >>> 8);
        }
        samples += end;
        return samples == MAX_SAMPLES;
    }

    synchronized void seal() {
        if (samples == 0 || sealed || erased) throw new IllegalStateException("Empty or closed take");
        int size = samples * 2;
        ByteBuffer b = ByteBuffer.wrap(wave).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(0x46464952).putInt(36 + size).putInt(0x45564157).putInt(0x20746d66);
        b.putInt(16).putShort((short)1).putShort((short)1).putInt(RATE).putInt(RATE * 2);
        b.putShort((short)2).putShort((short)16).putInt(0x61746164).putInt(size);
        sealed = true;
    }

    synchronized int length() {
        if (!sealed || erased) throw new IllegalStateException("Take unavailable");
        return 44 + 2 * samples;
    }
    synchronized int read(long position, byte[] target, int offset, int requested) {
        if (erased || position < 0 || position >= length()) return -1;
        int bytes = Math.min(length() - (int)position, requested);
        System.arraycopy(wave, (int)position, target, offset, bytes);
        return bytes;
    }
    synchronized void write(OutputStream out) throws IOException {
        out.write(wave, 0, length());
    }
    synchronized void discard() {
        Arrays.fill(wave, (byte)0);
        erased = true;
        samples = 0;
    }
}
