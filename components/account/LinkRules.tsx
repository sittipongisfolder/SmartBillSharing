/**
 * What holds for every registration link, for the pages that follow a request
 * for one. The same for everyone, and no promise that a mail comes: a limit, or
 * an address with nothing pending, must not show here.
 */
export default function LinkRules() {
  return (
    <>
      <li>ใช้ได้เฉพาะข้อมูลที่สมัครครั้งล่าสุด และลิงก์จากอีเมลฉบับล่าสุด ลิงก์ก่อนหน้านั้นใช้ไม่ได้</li>
      <li>ชื่อและเลขท้ายบัญชีในอีเมลต้องเป็นของคุณ ถ้าไม่ใช่ อย่ากดยืนยัน</li>
      <li>ส่งได้ไม่เกิน 3 ฉบับต่อชั่วโมง ถ้าไม่ได้รับ ดูในโฟลเดอร์สแปม หรือรอ 1 ชั่วโมงแล้วกดส่งอีกครั้ง</li>
    </>
  );
}
