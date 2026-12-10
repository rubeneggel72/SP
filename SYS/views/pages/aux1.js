
      
      //ENTREGA/////////////////////////////////////////////////
      //ENTREGA/////////////////////////////////////////////////
      //ENTREGA/////////////////////////////////////////////////
      //ENTREGA/////////////////////////////////////////////////


      function agregarentrega() {
        console.log('agregar entrega')
        let entrega = document.getElementById("entrega").value;
        if (entrega == "") { entrega = entrega + ",,,0,0,0,0,,0,''" + + ",,,,,," }
        else {
          entrega = entrega + ";,,,0,0,0,0,,," + + ",,,,,,"
        }
        document.getElementById("entrega").value =entrega
        actualizarentregatabla()

      }

      function actualizarentregatabla() {
        console.log('actualizarentregatabla')
        let entrega = document.getElementById("entrega").value;
        let precioventa1 = document.getElementById("precioventa").value;
        let precioventa2 = document.getElementById("numero01").value;
        let text = ""
        let text1 = ""
         let text_solovista = ""
        let text1_solovista = ""
        puntoventa = 0
        numerofactura = 0
        monto1p = 0
        monto1u = 0
        monto2p = 0
        monto2u = 0
        let monto1 = 0
        let monto2 = 0
        porc1 = ""
        porc2 = ""
        let color = ""
        let arrentrega = String(entrega).split(';');

        document.getElementById("entregacant").value = arrentrega.length
        console.log('cant..:' + arrentregaentrega.length)
        for (i = 0; i < arrentrega.length; i++) {
          let arr = String(arrentrega[i]).split(',');


          text1 = '<tr> '
          text1 = text1 + '<td> <input id="entregatitulo_' + i + '" type="text" value="' + arr[1] + '" onchange="actualizarentrega() ">'
          text1 = text1 + '<td> <input id="entregaremito_' + i + '"type="text" value="' + arr[2] + '" onchange="actualizarentrega() ">'
          text1 = text1 + '<td> <input id="entregaporcentaje' + i + '" type="number" step="0.001" m=in"0" value="' + arr[3] + '" onchange="actualizarentrega() ">'
          text1 = text1 + '<td> <input id="entregafecha' + i + '" type="text" value="' + arr[4] + '" onchange="actualizarentrega()">'
          text1 = text1 + '<td> <input id="entregaobservacion_' + i + '" type="text" value="' + arr[5] + '"onchange="actualizarentrega() ">'       
          text1 = text1 + '<td> <buttom onclick="eliminarentrega(' + i + ')"> <i class="bi bi-trash"></i> </buttom></td></tr>'
          text = text + text1

          text1solovista = '<tr> '
          text1solovista = text1solovista + '<td> <input disabled id="entregatitulo_' + i + '" type="text" value="' + arr[1] + '" onchange="actualizarentrega() ">'
          text1solovista = text1solovista + '<td> <input disabled id="entregaremito_' + i + '"type="text" value="' + arr[2] + '" onchange="actualizarentrega() ">'
          text1solovista = text1solovista + '<td> <input disabled id="entregaporcentaje' + i + '" type="number" step="0.001" m=in"0" value="' + arr[3] + '" onchange="actualizarentrega() ">'
          text1solovista = text1solovista + '<td> <input disabled id="entregafecha' + i + '" type="text" value="' + arr[4] + '" onchange="actualizarentrega()">'
          text1solovista = text1solovista + '<td> <input disabled id="entregaobservacion_' + i + '" type="text" value="' + arr[5] + '"onchange="actualizarentrega() ">'
         
          text1 = text1 + '<td> <buttom onclick="eliminarentrega(' + i + ')"> <i class="bi bi-trash"></i> </buttom></td></tr>'
          text_solovista = text_solovista + text1_solovista
          monto1 = monto1 + parseFloat(arr[3])
          
          console.log('' + monto1)
        }
        if (monto1 == 100) {
          porc1 = "COMPLETA"
          color1 = "background-color:greenyellow;"
        }
        else {
          porc1 = "INCOMPLETA"
          color1 = "background-color:tomato;"
        }
       
        text = text + ' <tr ><td></td><td>  </td><td>  </td><td>  </td><td   ><div id="entregares1">' + monto1 + '</div>  </td><td >' + porc1 + '   </td> <td  ><div id="entregares2">' + monto2 + ' <div>  </td> <td >' + porc2 + '   </td><tr>'
        text_solovista = text_solovista + ' <tr ><td></td><td>  </td><td>  </td><td>  </td><td   ><div id="entregares1_solovista">' + monto1 + '</div>  </td><td >' + porc1 + '   </td> <td  ><div id="entregares2_solovista">' + monto2 + ' <div>  </td> <td >' + porc2 + '   </td><tr>'
        document.getElementById("entregatabla").innerHTML = text
        document.getElementById("entregatabla_solovista").innerHTML = text_solovista
        document.getElementById("entregares1").style = color1
       
        document.getElementById("entregares1_solovista").style = color1
       
        let resumen=document.getElementById("string08").value
        arrresumen=resumen.split(",")
        for(i=0;i<6;i++){
          if (arrresumen[i]==undefined){arrresumen[i]=0}
        }
        let porcentaje1=0
        
       
       
        resumen=arrresumen[0]+","+porcentaje1+","+porcentaje2+","+arrresumen[3]+","+arrresumen[4]+","+arrresumen[5]
        document.getElementById("string08").value=resumen



      }

      function actualizarentrega() {
        console.log('actualizarentrega')
        let text = ""

        let cant = document.getElementById("entregacant").value
        console.log('cant :' + cant)
        for (let i = 0; i < cant; i++) {
          console.log('i :' + i)

          if (i != 0) { text = text + ";" }
          let a = document.getElementById("entretitulo_" + i).value
          let b = document.getElementById("entregaremito_" + i).value
          let c = document.getElementById("entregaporcentaje_" + i).value
          let d = document.getElementById("entregafecha_" + i).value
          let e = document.getElementById("entregaobservacion_" + i).value
       
          text = text + a + "," + b + "," + c + "," + d + "," + e + ",,,,,,"
        }
        document.getElementById("entrega").value = text
        actualizarentregatabla()

      }

      function eliminarentrega(a) {
        let borrararchivo = confirm("¿Desea eliminar registro de entrega?");
        let text = ""
        let text1 = ""
        let cant = document.getElementById("entregacant").value
        console.log('cant :' + cant)

        if (cant == 1) { text = ",,,0,0,0,0,," + ",,,,,," }
        else {
          ii = 0
          for (i = 0; i < cant; i++) {
            if (i != a) {
              if (ii != 0) { text = text + ";" }
              let a = document.getElementById("entretitulo_" + i).value
              let b = document.getElementById("entregaremito_" + i).value
              let c = document.getElementById("entregaporcentaje_" + i).value
              let d = document.getElementById("entregafecha_" + i).value
              let e = document.getElementById("entregaobservacion_" + i).value
              text = text + a + "," + b + "," + c + "," + d + "," + e + ",,,,,,"
              ii++
            }
          }
        }
        document.getElementById("entrega").value = text
        actualizarentregatabla()

      }