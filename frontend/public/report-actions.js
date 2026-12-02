document.addEventListener("DOMContentLoaded", function () {
  var btn = document.getElementById("zu-print-btn");
  if (btn) {
    btn.addEventListener("click", function () {
      window.print();
    });
  }
});
