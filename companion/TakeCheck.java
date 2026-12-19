package dev.blueraddish.ucli.companion;

import java.io.*;
import java.util.Arrays;

// Host-only test, excluded from Android packaging.
public final class TakeCheck {
    private interface Check { void run() throws Exception; }
    private static void closed(Check check) throws Exception {
        try { check.run(); throw new AssertionError("Expected a closed take"); }
        catch (IllegalStateException expected) {}
    }

    public static void main(String[] args) throws Exception {
        for (int i=0;i<128;i++) {
            boolean visible=(i&1)!=0, allow=(i&2)!=0, locked=(i&4)!=0;
            boolean notice=(i&8)!=0, permission=(i&16)!=0, input=(i&32)!=0, muted=(i&64)!=0;
            boolean allowed=notice && permission && input && !muted && (locked ? allow : visible);
            String reason=Take.interruption(visible,allow,locked,notice,permission,input,muted,299999,2999);
            assert (reason==null)==allowed : i;
        }
        assert Take.interruption(true,false,false,true,true,true,false,300000,0)!=null;
        assert Take.interruption(true,false,false,true,true,true,false,0,3000)!=null;
        Take.Wake wake=new Take.Wake();
        assert wake.next(false,true,false,0)==Take.Wake.Action.END;
        assert wake.next(false,false,true,0)==Take.Wake.Action.END;
        assert wake.next(false,true,true,1)==Take.Wake.Action.ACCEPT;
        assert wake.next(false,true,false,10)==Take.Wake.Action.HOLD;
        assert wake.next(false,true,false,609)==Take.Wake.Action.HOLD;
        assert wake.next(true,true,false,609)==Take.Wake.Action.DRAIN;
        assert wake.next(true,true,false,700)==Take.Wake.Action.DRAIN;
        wake.drained();
        assert wake.next(true,true,false,800)==Take.Wake.Action.ACCEPT;
        assert wake.next(false,true,false,801)==Take.Wake.Action.END;
        assert wake.next(false,true,true,850)==Take.Wake.Action.ACCEPT;
        assert wake.next(true,true,false,865)==Take.Wake.Action.DRAIN;
        wake.drained();
        assert wake.next(true,true,false,880)==Take.Wake.Action.ACCEPT;
        assert wake.next(false,true,true,900)==Take.Wake.Action.ACCEPT;
        assert wake.next(false,true,false,950)==Take.Wake.Action.HOLD;
        assert wake.next(false,true,false,1550)==Take.Wake.Action.END;
        System.out.println("PASS wake race, no samples during handover, queue flush and bounded exit");
        short[] pattern={Short.MIN_VALUE,-1,0,1,Short.MAX_VALUE};
        short[] frame=new short[1600];
        for (int i=0;i<frame.length;i++) frame[i]=pattern[i%pattern.length];
        for (String name:new String[]{"short","full"}) {
            Take take=new Take();
            closed(take::seal);
            closed(()->take.write(new ByteArrayOutputStream()));
            boolean full=take.append(pattern,pattern.length);
            assert !full;
            if (name.equals("full")) {
                for (int i=0;i<3000;i++) full=take.append(frame,frame.length);
                assert full && take.count()==4800000;
            }
            take.seal();
            closed(take::seal);
            closed(()->take.append(pattern,1));
            byte[] first=new byte[15];
            assert take.read(44,first,2,10)==10;
            assert Arrays.equals(Arrays.copyOfRange(first,2,12),new byte[]{0,-128,-1,-1,0,0,1,0,-1,127});
            assert take.read(take.length()-1,first,0,3)==1;
            assert take.read(take.length(),first,0,3)==-1;
            try (OutputStream file=new FileOutputStream(new File(args[0],name+".wav"))) { take.write(file); }
            take.discard();
            assert take.count()==0 && take.read(0,first,0,1)==-1;
            closed(()->take.write(new ByteArrayOutputStream()));
            closed(()->take.append(pattern,1));
        }
        System.out.println("PASS 128 recording states, duration and idle limits, chunk boundaries, review and discard");
    }
}
