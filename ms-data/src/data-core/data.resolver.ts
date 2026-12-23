import { ForbiddenException, Inject } from '@nestjs/common';
import { Resolver, Query, Mutation, Args, Context, Info } from '@nestjs/graphql';
import type { GraphQLResolveInfo } from 'graphql';
import { DataService } from './data.service';
import { Order } from './entities/order.entity';
import { AuthPayload } from '../shared';

interface GqlContext {
  user: AuthPayload;
  credential?: string;
}

/**
 * Punto de aplicacion de la politica de autorizacion.
 *
 *   AUTHZ_ENFORCEMENT=middleware (por defecto): la decision se toma en AuthMiddleware,
 *     antes de ejecutar la consulta, a partir del texto de la peticion. Es el
 *     comportamiento original de T1..T6 y este resolver no comprueba nada.
 *
 *   AUTHZ_ENFORCEMENT=resolver: AuthMiddleware solo autentica. Cada campo raiz se
 *     autoriza aqui, con el tipo de operacion que informa el motor GraphQL y con el
 *     propietario real del objeto. Si el propietario no se conoce, se deniega.
 *     La decision la sigue tomando el guard (RBAC o ABAC) del ms-auth activo.
 */
@Resolver(() => Order)
export class DataResolver {
  private readonly enforceInResolver = process.env.AUTHZ_ENFORCEMENT === 'resolver';

  constructor(
    private readonly dataService: DataService,
    @Inject('AUTH_HTTP_SERVICE') private readonly authHttpService: any,
  ) {}

  private async authorize(
    ctx: GqlContext,
    info: GraphQLResolveInfo,
    resource: string,
    resourceOwnerId?: string,
  ): Promise<void> {
    if (!ctx.credential || !resourceOwnerId) {
      throw new ForbiddenException('Access denied');
    }
    const decision = await this.authHttpService.validate({
      credential: ctx.credential,
      action: info.operation.operation,
      resource,
      resourceOwnerId,
    });
    if (!decision?.isValid) {
      throw new ForbiddenException('Access denied');
    }
  }

  @Query(() => Order, { nullable: true, name: 'getOrder' })
  async getOrder(
    @Args('order_id', { type: () => String }) orderId: string,
    @Context() ctx: GqlContext,
    @Info() info: GraphQLResolveInfo,
  ): Promise<Order | null> {
    const order = await this.dataService.getOrderById(orderId, ctx.user);
    if (this.enforceInResolver && order) {
      await this.authorize(ctx, info, 'Order', order.customerId);
    }
    return order;
  }

  @Mutation(() => Order, { name: 'createOrder' })
  async createOrder(
    @Args('customer_id', { type: () => String }) customerId: string,
    @Args('product_ids', { type: () => [String] }) productIds: string[],
    @Args('seller_id', { type: () => String }) sellerId: string,
    @Context() ctx: GqlContext,
    @Info() info: GraphQLResolveInfo,
  ): Promise<Order> {
    if (this.enforceInResolver) {
      await this.authorize(ctx, info, 'Order', customerId);
    }
    return this.dataService.createOrder(customerId, productIds, sellerId, ctx.user);
  }
}
