// Exact display-only fixtures; CI verifies equality to the standalone bridge.
export const FIXTURES=Object.freeze({
 hello:{files:{"Main.java":"public class Main { public static void main(String[] args) { System.out.println(42); } }"},input:"",expected:"42",compileError:false},
 scanner:{files:{"Main.java":"import java.util.Scanner; public class Main { public static void main(String[] args) { Scanner s=new Scanner(System.in); System.out.println(s.nextInt()*2); } }"},input:"21\n",expected:"42",compileError:false},
 multifile:{files:{"Main.java":"public class Main { public static void main(String[] args) { System.out.println(Helper.answer()); } }","Helper.java":"class Helper { static int answer() { return 42; } }"},input:"",expected:"42",compileError:false},
 compile_error:{files:{"Main.java":"public class Main { public static void main(String[] args) { System.out.println( } }"},input:"",expected:"",compileError:true}
});
