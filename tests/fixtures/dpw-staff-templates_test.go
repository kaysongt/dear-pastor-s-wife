package templates_test
import ("bytes"; "html/template"; "os"; "strings"; "testing")
type values struct{ RedirectTo string; SiteURL string; TokenHash string }
func render(t *testing.T, filename string, v values) string {
 t.Helper(); src, err := os.ReadFile(filename); if err != nil {t.Fatal(err)}
 tpl,err:=template.New(filename).Parse(string(src));if err!=nil {t.Fatal(err)}
 var out bytes.Buffer; if err:=tpl.Execute(&out,v);err!=nil{t.Fatal(err)}
 return strings.TrimSpace(out.String())
}
func TestStaffAndPartnerTemplateRouting(t *testing.T){
 const staff = "https://dearpastorswife.org/staff-sign-in.html"
 const partner = "https://dearpastorswife.org/partner-sign-in.html"
 for _, action := range []string{"invite","recovery"} {
 for _, c := range []struct{ request, target string }{
 {staff, staff}, {"", partner}, {partner,partner},
 {staff+"?unexpected=1",partner}, {staff+"#extra",partner}, {staff+"/",partner},
 {"https://dearpastorswife.org.example.test/staff-sign-in.html",partner},
 {"https://dearpastorswife.org@other.example.test/staff-sign-in.html",partner},
 {"https://www.dearpastorswife.org/staff-sign-in.html",partner},
 } {
 t.Run(action+"/"+c.request,func(t *testing.T){
 const hash="synthetic-hash_1234567890"
 v:=values{c.request,"https://dearpastorswife.org",hash}
 rendered:=render(t,action+".html",v)
 want:=`href="`+c.target+"?token_hash="+hash+"&amp;type="+action+`"`
 if strings.Count(rendered,"href=")!=1 || !strings.Contains(rendered,want) { t.Fatalf("unexpected link; wanted %s",want) }
 if c.target==partner {
 if want:=render(t,"baseline-"+action+".html",v);rendered!=want{t.Fatal("partner template changed")}
 } else if !strings.Contains(rendered,"staff") || strings.Contains(rendered,"/partner-sign-in.html") {
 t.Fatal("staff email does not describe or use the staff path")
 }
 })
 }
 }
}
